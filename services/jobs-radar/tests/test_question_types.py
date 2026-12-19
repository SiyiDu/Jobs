import json
import uuid

import httpx
import pytest
from starlette.testclient import TestClient

from jobs_radar import question_types
from jobs_radar.extension_sync import EXTENSION_ID, ExtensionSync
from jobs_radar.luna_screening import ScreeningError
from jobs_radar.profiles import Profiles
from jobs_radar.server import create_server
from jobs_radar.store import Store


def provider(types, calls=None):
    """Name each field by its question line from `types`: (type, confidence)."""
    def handler(request):
        body = json.loads(request.content)
        if calls is not None: calls.append(body)
        answers = []
        for question in body['questions']:
            asked = question['instructions'].split('\n')[0].removeprefix('Question: ')
            chosen, confidence = types.get(asked, ('other', 0.99))
            answers.append({'type': 'choice', 'name': question['name'], 'choice': chosen, 'confidence': confidence})
        return httpx.Response(200, json={'answers': answers})
    return httpx.Client(transport=httpx.MockTransport(handler))


def field(field_id, question, kind='text', **extra):
    return {'fieldId': field_id, 'question': question, 'type': kind, 'description': '', 'section': '', 'options': []} | extra


def test_the_catalog_is_one_closed_choice_whose_rules_the_extension_can_read():
    ids = [item['id'] for item in question_types.CATALOG['types']]
    assert len(ids) == len(set(ids)) and 'other' not in ids
    assert len(question_types.CHOICES) <= 255
    for item in question_types.CATALOG['types']:
        rule = item['rule']
        assert item['question'].strip() and item['question'].endswith('.'), item['id']
        assert rule is None or rule.get('theme') or rule.get('answer') in {'extra', 'signature'}, item['id']
        for name, reader in item.get('params', {}).items():
            assert reader in {'number', 'date'}, item['id']


def test_general_employment_is_local_but_a_qualified_question_cannot_supply_that_fact(tmp_path):
    store = Store(tmp_path / 'employment.sqlite')
    questions = ['Do you have a job now?', 'Are you employed by this organization?']
    fields = [field(str(i), question, 'select-one', options=['Yes', 'No']) for i, question in enumerate(questions)]
    with provider({questions[0]: ('currently_employed', 0.99), questions[1]: ('employment_condition', 0.98)}) as client:
        results = question_types.recognize(store, fields, client)
    assert results['0']['type'] == 'currently_employed' and results['0']['type'] in question_types.RULES
    assert results['1']['type'] == 'employment_condition' and results['1']['type'] not in question_types.RULES
    assert question_types.candidates({'currently_employed': 0.7, 'employment_condition': 0.3}) is None


def test_each_field_text_is_judged_once_and_shared_by_every_later_page(tmp_path):
    store = Store(tmp_path / 'types.sqlite')
    calls = []
    fields = [field('a', 'Name of your university'), field('b', 'Which school do you attend?'),
              field('c', 'Name of your university')]
    with provider({'Name of your university': ('school', 0.97), 'Which school do you attend?': ('current_school', 0.95)}, calls) as client:
        first = question_types.recognize(store, fields, client)
        again = question_types.recognize(store, [field('z', 'Name of your university')], client)
    assert first == {'a': {'type': 'school', 'confidence': 0.97}, 'b': {'type': 'current_school', 'confidence': 0.95},
                     'c': {'type': 'school', 'confidence': 0.97}}
    assert again == {'z': {'type': 'school', 'confidence': 0.97}}
    # Two distinct texts in one request; the repeated text and the later page are remembered.
    assert len(calls) == 1 and len(calls[0]['questions']) == 2
    assert calls[0]['input'][0]['content'] == question_types.GUIDANCE
    assert {choice['value'] for choice in calls[0]['questions'][0]['choices']} == set(question_types.CHOICES)


def test_an_unsure_or_other_judgment_names_no_type_and_keeps_its_confidence(tmp_path):
    store = Store(tmp_path / 'types.sqlite')
    with provider({'GPA': ('gpa', 0.6), 'Tell us about a project': ('other', 0.99)}) as client:
        result = question_types.recognize(store, [field('g', 'GPA'), field('p', 'Tell us about a project', 'textarea')], client)
    assert result == {'g': {'type': None, 'confidence': 0.6}, 'p': {'type': None, 'confidence': 0.99}}


def spread_provider(spreads, calls):
    """Name each field by its question line from `spreads`: {type: probability}."""
    def handler(request):
        body = json.loads(request.content)
        calls.append(body)
        answers = []
        for question in body['questions']:
            asked = question['instructions'].split('\n')[0].removeprefix('Question: ')
            spread = spreads.get(asked, {'other': 0.99})
            chosen = max(spread, key=spread.get)
            answers.append({'type': 'choice', 'name': question['name'], 'choice': chosen, 'confidence': spread[chosen],
                            'probabilities': [{'value': value, 'probability': p} for value, p in spread.items()]})
        return httpx.Response(200, json={'answers': answers})
    return httpx.Client(transport=httpx.MockTransport(handler))


def test_an_unsure_field_names_the_types_it_is_torn_between_only_when_each_has_a_rule(tmp_path):
    store = Store(tmp_path / 'types.sqlite')
    calls = []
    spreads = {'Degree pursued': {'degree_enrolled': 0.66, 'degree': 0.32, 'other': 0.02},
               'Pay expected': {'salary_expectation': 0.81, 'salary_detail': 0.11, 'salary_period': 0.08},
               'Second email': {'email': 0.77, 'other': 0.23},
               'University': {'school': 0.97, 'current_school': 0.03}}
    fields = [field(key, key) for key in spreads]
    with spread_provider(spreads, calls) as client:
        first = question_types.recognize(store, fields, client)
        again = question_types.recognize(store, fields, client)
    assert first == again == {
        'Degree pursued': {'type': None, 'confidence': 0.66, 'candidates': ['degree_enrolled', 'degree']},
        # A set that needs a type left to the answer service, or other, names none.
        'Pay expected': {'type': None, 'confidence': 0.81},
        'Second email': {'type': None, 'confidence': 0.77},
        'University': {'type': 'school', 'confidence': 0.97}}
    assert len(calls) == 1


def test_an_unsure_judgment_remembered_before_candidates_were_kept_is_asked_once_more(tmp_path):
    from jobs_radar import decisions
    store = Store(tmp_path / 'types.sqlite')
    texts = {key: question_types.field_text(field(key, key)) for key in ('Degree pursued', 'University')}
    with store.connect(True) as c:
        decisions.remember(c, question_types.JUDGMENT, question_types.POLICY,
                           {texts['Degree pursued']: ('degree_enrolled', 0.66), texts['University']: ('school', 0.97)})
    calls = []
    spreads = {'Degree pursued': {'degree_enrolled': 0.66, 'degree': 0.32, 'other': 0.02}}
    with spread_provider(spreads, calls) as client:
        first = question_types.recognize(store, [field('d', 'Degree pursued'), field('u', 'University')], client)
        again = question_types.recognize(store, [field('d', 'Degree pursued')], client)
    assert first['d'] == again['d'] == {'type': None, 'confidence': 0.66, 'candidates': ['degree_enrolled', 'degree']}
    assert first['u'] == {'type': 'school', 'confidence': 0.97}
    # Only the unsure text is asked again, and only once.
    assert len(calls) == 1 and len(calls[0]['questions']) == 1


def test_the_judged_text_carries_the_fields_description_section_control_and_options(tmp_path):
    store = Store(tmp_path / 'types.sqlite')
    calls = []
    many = [f'Fixture option {index}' for index in range(45)]
    with provider({}, calls) as client:
        question_types.recognize(store, [field('d', 'Start date', 'date', section='Education 1', description='Month and year'),
                                         field('o', 'Degree', 'select-one', options=many)], client)
    texts = sorted(question['instructions'] for question in calls[0]['questions'])
    assert texts[0].splitlines() == ['Question: Degree', 'Control: select-one',
                                     'Options: ' + ' | '.join(many[:40]) + ' | … (5 more)']
    assert texts[1].splitlines() == ['Question: Start date', 'Description: Month and year', 'Section: Education 1', 'Control: date']


def test_a_provider_failure_remembers_nothing(tmp_path):
    store = Store(tmp_path / 'types.sqlite')
    failing = httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(500, json={})))
    with failing, pytest.raises(ScreeningError):
        question_types.recognize(store, [field('a', 'GPA')], failing)
    calls = []
    with provider({'GPA': ('gpa', 0.98)}, calls) as client:
        assert question_types.recognize(store, [field('a', 'GPA')], client)['a']['type'] == 'gpa'
    assert len(calls) == 1


@pytest.mark.parametrize('bad', [
    {'fields': []},
    {'fields': [field('a', ' ')]},
    {'fields': [field('a', 'GPA', 'Select One')]},
    {'fields': [field('a', 'GPA'), field('a', 'Degree')]},
    {'fields': [field('a', 'GPA', options=['x' * 501])]},
])
def test_invalid_fields_are_rejected_before_any_judgment(bad):
    with pytest.raises(ValueError):
        question_types.fields_input(bad)


def test_the_route_needs_the_extension_token_and_reports_a_provider_failure(tmp_path, monkeypatch):
    store = Store(tmp_path / 'routes.sqlite')
    origin = 'https://radar.test'
    server = create_server(store, origin)
    device = str(uuid.uuid4())
    ExtensionSync(store).pair(device, EXTENSION_ID)
    headers = {'Authorization': 'Bearer ' + Profiles(store).grant(device)}
    route = '/api/manage/question-types'
    body = {'fields': [field('a', 'Name of your university')]}
    answers = iter([{'a': {'type': 'school', 'confidence': 0.97}}, ScreeningError('provider_http')])

    def recognize(store, fields, client=None):
        outcome = next(answers)
        if isinstance(outcome, Exception): raise outcome
        return outcome
    monkeypatch.setattr(question_types, 'recognize', recognize)
    with TestClient(server.streamable_http_app(), headers={'X-Jobs-Protocol': '2'}, base_url=origin) as client:
        assert client.post(route, json=body).status_code == 401
        assert client.post(route, json={'fields': [field('a', 'GPA', 'Select One')]}, headers=headers).status_code == 400
        ok = client.post(route, json=body, headers=headers)
        assert ok.status_code == 200 and ok.json() == {'types': {'a': {'type': 'school', 'confidence': 0.97}}}
        failed = client.post(route, json=body, headers=headers)
        assert failed.status_code == 502 and failed.json() == {'error': 'question_types_unavailable'}
