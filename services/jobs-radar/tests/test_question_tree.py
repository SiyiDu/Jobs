import io
import json
import sqlite3
import sys
import uuid
from contextlib import redirect_stdout

import httpx
from starlette.testclient import TestClient

from jobs_radar import cli, question_tree, question_types
from jobs_radar.answer_context import normalized
from jobs_radar.extension_sync import EXTENSION_ID, ExtensionSync
from jobs_radar.profiles import Profiles
from jobs_radar.question_tree_replay import compare, exact_label, expected_final, outcome_of, replay
from jobs_radar.server import create_server
from jobs_radar.store import Store

DETAILS = {(item['question'], detail['question']): (item['id'], detail['id'])
           for item in question_tree.TREE['types'] for detail in item['details']}


def provider(types, details=None, calls=None, singles=None):
    """Round 1 names each field by its question line from `types`: (type, confidence).
    Round 2 answers {(question, detail id): (value, confidence)}; unlisted details are not stated.
    The single round answers from `singles` when given, else from `types`. An answer
    may add its probabilities: (value, confidence, {choice: probability})."""
    details = details or {}

    def handler(request):
        body = json.loads(request.content)
        if calls is not None: calls.append(body)
        guidance = body['input'][0]['content']
        answers = []
        for question in body['questions']:
            lines = question['instructions'].split('\n')
            asked = lines[0].removeprefix('Question: ')
            if guidance == question_tree.DETAIL_GUIDANCE:
                kind = next(line.removeprefix('Type: ') for line in lines if line.startswith('Type: '))
                judged = next(line.removeprefix('Judge: ') for line in lines if line.startswith('Judge: '))
                value = details.get((asked, DETAILS[kind, judged][1]), ('not_stated', 0.97))
            elif singles is not None and guidance == question_types.GUIDANCE:
                value = singles.get(asked, ('other', 0.99))
            else:
                value = types.get(asked, ('other', 0.99))
            chosen, confidence, *spread = value
            answer = {'type': 'choice', 'name': question['name'], 'choice': chosen, 'confidence': confidence}
            if spread: answer['probabilities'] = [{'value': choice, 'probability': share} for choice, share in spread[0].items()]
            answers.append(answer)
        return httpx.Response(200, json={'answers': answers})
    return httpx.Client(transport=httpx.MockTransport(handler))


def field(field_id, question, kind='text', **extra):
    return {'fieldId': field_id, 'question': question, 'type': kind, 'description': '', 'section': '', 'options': []} | extra


def rows(store):
    with store.connect() as c:
        return {row['judgment']: row['n'] for row in c.execute('SELECT judgment,count(*) AS n FROM decisions GROUP BY judgment')}


def test_the_tree_is_one_closed_choice_whose_details_can_be_not_stated_and_name_existing_rules():
    existing = {item['id']: item for item in question_types.CATALOG['types']}
    assert 40 <= len(question_tree.CHOICES) <= 45 and 'other' in question_tree.CHOICES
    for item in question_tree.TREE['types']:
        assert item['question'].endswith('.') and item['id'] != 'other', item['id']
        ids = {detail['id']: {choice[0] for choice in detail['choices']} for detail in item['details']}
        for detail in item['details']:
            assert 'not_stated' in ids[detail['id']] and detail['question'].endswith('.'), (item['id'], detail['id'])
        for when, target in item['maps']:
            # A target is an existing type with a rule; a guard type (rule null) is never named.
            assert target is None or existing[target]['rule'] is not None, (item['id'], target)
            for name, value in when.items():
                assert set(value if isinstance(value, list) else [value]) <= ids[name], (item['id'], name)


def test_while_off_recognition_is_the_single_round_as_before(tmp_path):
    store = Store(tmp_path / 'tree.sqlite')
    calls = []
    assert question_tree.enabled(store) is False
    with provider({'Name of your university': ('school', 0.97)}, calls=calls) as client:
        result = question_tree.recognize_active(store, [field('a', 'Name of your university')], client)
    assert result == {'a': {'type': 'school', 'confidence': 0.97}}
    assert len(calls) == 1 and calls[0]['input'][0]['content'] == question_types.GUIDANCE
    assert rows(store) == {question_types.JUDGMENT: 1}


def test_while_on_round_two_names_the_existing_type_from_the_details(tmp_path):
    store = Store(tmp_path / 'tree.sqlite')
    question_tree.set_enabled(store, True)
    calls = []
    types = {'Preferred First Name': ('name', 0.98), 'Will you now or in the future require visa sponsorship?': ('sponsorship', 0.97),
             'Mobile phone': ('phone', 0.99), 'Email address': ('email', 0.99), 'Gender': ('self_identification', 0.99)}
    details = {('Preferred First Name', 'part'): ('first', 0.96), ('Preferred First Name', 'form'): ('preferred', 0.95),
               ('Will you now or in the future require visa sponsorship?', 'time'): ('now_or_future', 0.98),
               ('Will you now or in the future require visa sponsorship?', 'direction'): ('needed', 0.99),
               ('Mobile phone', 'part'): ('number', 0.97), ('Gender', 'item'): ('gender', 0.99)}
    fields = [field('a', 'Preferred First Name'), field('b', 'Will you now or in the future require visa sponsorship?', 'radio',
                                                        options=['Yes', 'No']),
              field('c', 'Mobile phone'), field('d', 'Email address'), field('e', 'Gender', 'select', options=['Male', 'Female'])]
    with provider(types, details, calls) as client:
        result = question_tree.recognize_active(store, fields, client)
    assert {key: value['type'] for key, value in result.items()} == {
        'a': 'preferred_first_name', 'b': 'sponsorship', 'c': 'phone', 'd': 'email', 'e': 'gender'}
    assert result['a']['confidence'] == 0.95 and result['b']['confidence'] == 0.97
    # Round 1 offers the tree; round 2 asks only the details deciding a rule, each with not stated.
    assert len(calls) == 2
    assert {choice['value'] for choice in calls[0]['questions'][0]['choices']} == set(question_tree.CHOICES)
    assert calls[1]['input'][0]['content'] == question_tree.DETAIL_GUIDANCE
    assert len(calls[1]['questions']) == 2 + 3 + 1 + 1
    assert all('not_stated' in {choice['value'] for choice in question['choices']} for question in calls[1]['questions'])


def test_questions_whose_answer_would_change_or_that_are_new_go_to_the_answer_service(tmp_path):
    store = Store(tmp_path / 'tree.sqlite')
    question_tree.set_enabled(store, True)
    calls = []
    asked = {
        'Can you work in the United States without visa sponsorship?': ('sponsorship', {'direction': 'without'}),
        'Will you require sponsorship after your OPT ends?': ('sponsorship', {'time': 'another', 'direction': 'needed'}),
        'If hired, can you provide proof of eligibility to work?': ('work_authorization', {'condition': 'proof'}),
        'Are you authorized to work for any employer?': ('work_authorization', {'condition': 'any_employer'}),
        'Are you currently on F-1 OPT?': ('visa_status', {'asks': 'named'}),
        'Is your spouse serving in the military?': ('military_service', {}),
        'Have you previously applied to this company?': ('prior_relationship', {}),
        'Twitter': ('link', {'site': 'other_site'}),
        'Minor': ('field_of_study', {'which': 'minor'}),
        'Are you a national of any of the following countries: A, B or C?': ('legal_other', {}),
        'Country of citizenship or permanent residence': ('citizenship', {'asks': 'citizenship_or_residence'}),
        'Is your GPA 3.0 or higher?': ('gpa', {'form': 'meets'}),
        'Are you of legal working age?': ('age', {'asks': 'legal'}),
        'Preferred work location': ('preferred_work_location', {}),
        'Do you agree to the privacy notice?': ('consent', {'covers':'application', 'effect':'affirm'}),
        'I withdraw my consent to application data processing.': ('consent', {'covers':'application', 'effect':'decline'}),
        'Candidate data processing choice': ('consent', {'covers':'application', 'effect':'not_stated'}),
    }
    types = {question: (kind, 0.98) for question, (kind, _) in asked.items()}
    details = {(question, name): (value, 0.97) for question, (_, values) in asked.items() for name, value in values.items()}
    fields = [field(f'f{index}', question, 'radio', options=['Yes', 'No']) for index, question in enumerate(asked)]
    with provider(types, details, calls) as client:
        result = question_tree.recognize(store, fields, client)
    named = {question: result[f'f{index}']['type'] for index, question in enumerate(asked)}
    # Only the consent scope supported by a Profile declaration names that rule.
    assert named.pop('Do you agree to the privacy notice?') == 'application_terms'
    assert named.pop('I withdraw my consent to application data processing.') == 'consent'
    assert named.pop('Candidate data processing choice') == 'consent'
    assert set(named.values()) == {None}
    # New types and types with one result are not asked a second round.
    judged = {question['instructions'].split('\n')[0].removeprefix('Question: ') for question in calls[1]['questions']}
    assert 'Do you agree to the privacy notice?' in judged
    assert not judged & {'Is your spouse serving in the military?', 'Have you previously applied to this company?',
                         'Preferred work location',
                         'Are you a national of any of the following countries: A, B or C?'}


def test_an_unsure_type_or_detail_leaves_the_whole_field_to_the_answer_service(tmp_path):
    store = Store(tmp_path / 'tree.sqlite')
    question_tree.set_enabled(store, True)
    calls = []
    types = {'Phone': ('phone', 0.85), 'Current Company': ('employment', 0.97)}
    details = {('Current Company', 'item'): ('employer', 0.98), ('Current Company', 'time'): ('current', 0.8)}
    with provider(types, details, calls) as client:
        result = question_tree.recognize(store, [field('a', 'Phone'), field('b', 'Current Company')], client)
    assert result == {'a': {'type': None, 'confidence': 0.85}, 'b': {'type': None, 'confidence': 0.8}}
    assert len(calls[1]['questions']) == 2


def detail_of(type_id, detail_id):
    return next(detail for detail in question_tree.TYPES[type_id]['details'] if detail['id'] == detail_id)


def test_choices_that_always_lead_to_the_same_existing_type_form_one_group():
    assert question_tree.groups('name', detail_of('name', 'form')) == [['legal', 'not_stated'], ['preferred']]
    assert question_tree.groups('sponsorship', detail_of('sponsorship', 'time')) == [
        ['now', 'future', 'now_or_future', 'not_stated'], ['another']]
    assert question_tree.groups('sponsorship', detail_of('sponsorship', 'country')) == [
        ['us', 'another', 'job_country', 'not_stated'], ['several']]
    assert question_tree.groups('field_of_study', detail_of('field_of_study', 'which')) == [['major', 'not_stated'], ['minor']]
    # Without probabilities the chosen choice keeps its own confidence.
    assert question_tree.grouped('name', detail_of('name', 'form'),
                                 {'choice': 'legal', 'confidence': 0.6, 'probabilities': {'legal': 0.6}}) == ('legal', 0.6)


# The types the extension answers from one general yes-or-no fact of the Profile.
GENERAL_FACTS = {'currently_student', 'graduated', 'internship_experience', 'weekly_hours', 'relocation', 'onsite', 'travel',
                 'work_relationships', 'currently_employed'}


def test_every_type_answered_from_a_general_fact_has_the_one_condition_detail_that_leads_to_the_answer_service():
    limits = {type_id: detail_of(type_id, 'condition') for type_id in GENERAL_FACTS}
    assert all(limit == limits['onsite'] for limit in limits.values())
    for type_id in GENERAL_FACTS:
        assert question_tree.TYPES[type_id]['maps'][0] == [{'condition': 'condition'}, None], type_id
        assert question_tree.groups(type_id, limits[type_id]) == [['none', 'not_stated'], ['condition']], type_id


def test_a_field_with_a_condition_a_named_school_or_a_named_place_goes_to_the_answer_service(tmp_path):
    store = Store(tmp_path / 'tree.sqlite')
    question_tree.set_enabled(store, True)
    asked = {
        'Can you work from our downtown office three days a week?': ('onsite', {'condition': 'condition'}, None),
        'Are you willing to work onsite?': ('onsite', {'condition': 'none'}, 'onsite'),
        'Are you a current student at Example University?': ('currently_student', {'condition': 'condition'}, None),
        'Are you currently enrolled in a degree program?': ('currently_student', {'condition': 'none'}, 'education_attending'),
        'Are you currently employed?': ('currently_employed', {'condition': 'none'}, 'currently_employed'),
        'Are you currently employed full time?': ('currently_employed', {'condition': 'condition'}, None),
        'Are you willing to travel up to half of the time?': ('travel', {'condition': 'condition'}, None),
        'Are you willing to travel for this role?': ('travel', {}, 'travel'),
        'Would you relocate at your own cost?': ('relocation', {'asks': 'willing', 'condition': 'condition'}, None),
        'Do you have a relative in our finance team?': ('work_relationships', {'condition': 'condition'}, None),
        'Do you live in either of the two states named above?': ('address', {'part': 'named_place'}, None),
        'Where are you based?': ('address', {'part': 'not_stated'}, 'current_location'),
        'Home address': ('address', {'part': 'full'}, 'full_address'),
    }
    types = {question: (kind, 0.98) for question, (kind, _, _) in asked.items()}
    details = {(question, name): (value, 0.96) for question, (_, values, _) in asked.items() for name, value in values.items()}
    with provider(types, details) as client:
        result = question_tree.recognize(store, [field(question, question) for question in asked], client)
    assert {question: result[question]['type'] for question in asked} == {question: target for question, (_, _, target) in asked.items()}


def test_a_veteran_split_is_one_choice_when_the_options_name_protected_veterans(tmp_path):
    store = Store(tmp_path / 'tree.sqlite')
    question_tree.set_enabled(store, True)
    item = detail_of('self_identification', 'item')
    protected = ['I identify as one or more of the classifications of protected veterans', 'I am not a veteran']
    # The extension answers a veteran question with such options by the protected-veteran rule.
    assert ['veteran', 'protected_veteran'] in question_tree.groups('self_identification', item, protected)
    assert ['veteran'] in question_tree.groups('self_identification', item, ['Yes', 'No'])
    split = ('protected_veteran', 0.7, {'protected_veteran': 0.7, 'veteran': 0.27, 'gender': 0.03})
    fields = [field('a', 'Veteran status (see the definitions above)', 'select', options=protected),
              field('b', 'Veteran status (choose one)', 'select', options=['Yes', 'No'])]
    with provider({row['question']: ('self_identification', 0.98) for row in fields},
                  {(row['question'], 'item'): split for row in fields}) as client:
        result = question_tree.recognize(store, fields, client)
    assert result == {'a': {'type': 'protected_veteran', 'confidence': 0.97}, 'b': {'type': None, 'confidence': 0.7}}


def test_a_detail_split_between_choices_of_one_group_is_sure_and_other_splits_are_not(tmp_path):
    store = Store(tmp_path / 'tree.sqlite')
    question_tree.set_enabled(store, True)
    types = {'Last name': ('name', 0.99), 'First name': ('name', 0.99), 'Sponsorship (US)': ('sponsorship', 0.98),
             'Sponsorship for any posted location': ('sponsorship', 0.98), 'Minor': ('field_of_study', 0.97)}
    details = {('Last name', 'part'): ('last', 0.97),
               ('Last name', 'form'): ('legal', 0.5, {'legal': 0.5, 'not_stated': 0.45, 'preferred': 0.05}),
               ('First name', 'part'): ('first', 0.99),
               ('First name', 'form'): ('legal', 0.5, {'legal': 0.5, 'preferred': 0.45, 'not_stated': 0.05}),
               ('Sponsorship (US)', 'time'): ('now_or_future', 0.5, {'now_or_future': 0.5, 'future': 0.48, 'another': 0.02}),
               ('Sponsorship (US)', 'country'): ('us', 0.5, {'us': 0.5, 'not_stated': 0.45, 'several': 0.05}),
               ('Sponsorship (US)', 'direction'): ('needed', 0.99),
               ('Sponsorship for any posted location', 'time'): ('now_or_future', 0.99),
               ('Sponsorship for any posted location', 'country'): ('several', 0.6, {'several': 0.6, 'job_country': 0.35, 'us': 0.05}),
               ('Sponsorship for any posted location', 'direction'): ('needed', 0.99),
               ('Minor', 'which'): ('minor', 0.6, {'minor': 0.6, 'major': 0.3, 'not_stated': 0.1})}
    with provider(types, details) as client:
        result = question_tree.recognize(store, [field(key, key) for key in types], client)
    assert result == {'Last name': {'type': 'last_name', 'confidence': 0.95},
                      'First name': {'type': None, 'confidence': 0.55},
                      'Sponsorship (US)': {'type': 'sponsorship', 'confidence': 0.95},
                      'Sponsorship for any posted location': {'type': None, 'confidence': 0.6},
                      'Minor': {'type': None, 'confidence': 0.6}}
    # The remembered confidence is the group's, so the next page reads the same result.
    with store.connect() as c:
        stored = {row['input'].split('\n')[0]: (row['choice'], row['confidence']) for row in c.execute(
            "SELECT input,choice,confidence FROM decisions WHERE judgment='question_tree_detail' AND input LIKE '%Judge: Whether the field asks for the legal%'")}
    assert stored == {'Question: Last name': ('legal', 0.95), 'Question: First name': ('legal', 0.55)}


def test_each_mode_keeps_its_own_records_across_switching(tmp_path):
    store = Store(tmp_path / 'tree.sqlite')
    calls = []
    fields = [field('a', 'Middle Name')]
    with provider({'Middle Name': ('middle_name', 0.98)}, calls=calls) as client:
        old = question_tree.recognize_active(store, fields, client)
    question_tree.set_enabled(store, True)
    with provider({'Middle Name': ('name', 0.99)}, {('Middle Name', 'part'): ('middle', 0.99)}, calls) as client:
        new = question_tree.recognize_active(store, fields, client)
    assert old == {'a': {'type': 'middle_name', 'confidence': 0.98}} and new == {'a': {'type': 'middle_name', 'confidence': 0.97}}
    count = len(calls)
    for on in (False, True, False, True):
        question_tree.set_enabled(store, on)
        with provider({}, calls=calls) as client:
            assert question_tree.recognize_active(store, fields, client) == (new if on else old)
    # Switching back and forth asks nothing again; each mode reads its own records.
    assert len(calls) == count == 3
    # Round 2 judged both name details (part, form).
    assert rows(store) == {question_types.JUDGMENT: 1, question_tree.TYPE_JUDGMENT: 1, question_tree.DETAIL_JUDGMENT: 2}


def test_saved_answers_are_related_by_the_active_modes_types(tmp_path):
    store = Store(tmp_path / 'tree.sqlite')
    with provider({'Gender': ('gender', 0.99)}) as client:
        question_tree.recognize_active(store, [field('a', 'Gender')], client)
    question_tree.set_enabled(store, True)
    with provider({'Gender': ('self_identification', 0.99)}, {('Gender', 'item'): ('gender', 0.99)}) as client:
        question_tree.recognize_active(store, [field('a', 'Gender')], client)
    assert question_tree.asked_types_active(store) == {normalized('Gender'): {'self_identification'}}
    question_tree.set_enabled(store, False)
    assert question_tree.asked_types_active(store) == {normalized('Gender'): {'gender'}}


def test_the_route_follows_the_switch_on_each_request(tmp_path, monkeypatch):
    store = Store(tmp_path / 'routes.sqlite')
    origin = 'https://radar.test'
    server = create_server(store, origin)
    device = str(uuid.uuid4())
    ExtensionSync(store).pair(device, EXTENSION_ID)
    headers = {'Authorization': 'Bearer ' + Profiles(store).grant(device)}
    monkeypatch.setattr(question_types, 'recognize', lambda store, fields, client=None: {'a': {'type': 'first_name', 'confidence': 0.9}})
    monkeypatch.setattr(question_tree, 'recognize', lambda store, fields, client=None: {'a': {'type': None, 'confidence': 0.5}})
    body = {'fields': [field('a', 'First Name')]}
    with TestClient(server.streamable_http_app(), headers={'X-Jobs-Protocol': '2'}, base_url=origin) as client:
        assert client.post('/api/manage/question-types', json=body, headers=headers).json()['types']['a']['type'] == 'first_name'
        question_tree.set_enabled(store, True)
        assert client.post('/api/manage/question-types', json=body, headers=headers).json()['types']['a']['type'] is None
        question_tree.set_enabled(store, False)
        assert client.post('/api/manage/question-types', json=body, headers=headers).json()['types']['a']['type'] == 'first_name'


def run_cli(monkeypatch, *args, stdin=''):
    monkeypatch.setattr(sys, 'argv', ['jobs-radar', *args])
    monkeypatch.setattr(sys, 'stdin', io.StringIO(stdin))
    output = io.StringIO()
    with redirect_stdout(output):
        cli.main()
    return json.loads(output.getvalue())


def test_the_switch_command_shows_and_sets_the_mode(tmp_path, monkeypatch):
    path = str(tmp_path / 'cli.sqlite')
    assert run_cli(monkeypatch, '--db', path, 'question-tree') == {'questionTree': 'off'}
    assert run_cli(monkeypatch, '--db', path, 'question-tree', 'on') == {'questionTree': 'on'}
    assert question_tree.enabled(Store(path)) is True
    assert run_cli(monkeypatch, '--db', path, 'question-tree', 'off') == {'questionTree': 'off'}


SET = [
    {'id': 1, 'question': 'Will you require sponsorship now or in the future?', 'control_type': 'radio', 'options': ['Yes', 'No'],
     'kind': 'common', 'expected': {'type': 'sponsorship', 'details': {'time': 'now or in the future', 'direction': 'whether sponsorship is needed',
                                                                     'country': ['not stated', 'United States']}}},
    {'id': 2, 'question': 'Can you work without sponsorship?', 'control_type': 'radio', 'options': ['Yes', 'No'],
     'kind': 'inverted', 'expected': {'type': 'sponsorship', 'details': {'direction': 'whether they can work without sponsorship'}}},
    {'id': 3, 'question': 'Twitter', 'kind': 'gap', 'expected': {'type': 'link', 'details': {'site': '+another site'}}},
    {'id': 4, 'question': 'Are you a veteran spouse?', 'kind': 'gap', 'expected': {'type': 'military_service', 'details': {'time': '+military spouse'}}},
    {'id': 5, 'question': 'Export countries', 'kind': 'similar', 'expected': {'type': 'legal_other', 'details': {}}},
    {'id': 6, 'question': 'Why us?', 'kind': 'fallback', 'expected': {'type': 'other', 'details': {}}},
    {'id': 7, 'question': 'Your last name', 'kind': 'common', 'expected': {'type': 'name', 'details': {'part': 'last name', 'form': 'not stated'}}},
    {'id': 8, 'question': 'Your first name', 'kind': 'common', 'expected': {'type': 'name', 'details': {'part': 'first name', 'form': 'not stated'}}},
    {'id': 9, 'question': 'School you attend now', 'kind': 'common', 'expected': {'type': 'school', 'details': {}}},
]


def replay_provider(calls):
    types = {'Will you require sponsorship now or in the future?': ('sponsorship', 0.97), 'Can you work without sponsorship?': ('sponsorship', 0.8),
             'Twitter': ('link', 0.95), 'Are you a veteran spouse?': ('military_service', 0.93),
             'Export countries': ('citizenship', 0.95), 'Why us?': ('other', 0.99), 'Your last name': ('name', 0.99),
             'Your first name': ('name', 0.99), 'School you attend now': ('school', 0.99)}
    details = {('Will you require sponsorship now or in the future?', 'time'): ('now_or_future', 0.99),
               ('Will you require sponsorship now or in the future?', 'direction'): ('needed', 0.99),
               ('Can you work without sponsorship?', 'direction'): ('needed', 0.9),
               ('Twitter', 'site'): ('website', 0.9), ('Are you a veteran spouse?', 'asks'): ('spouse', 0.95),
               ('Your last name', 'part'): ('first', 0.95), ('Your first name', 'part'): ('first', 0.99), ('Your first name', 'form'): ('legal', 0.95)}
    singles = {'Will you require sponsorship now or in the future?': ('sponsorship', 0.95),
               'Can you work without sponsorship?': ('sponsorship', 0.96), 'Twitter': ('personal_website', 0.93),
               'Are you a veteran spouse?': ('veteran', 0.91), 'Export countries': ('citizenship', 0.94), 'Why us?': ('other', 0.99),
               'Your last name': ('last_name', 0.99), 'Your first name': ('first_name', 0.6), 'School you attend now': ('current_school', 0.97)}
    return provider(types, details, calls, singles)


def test_the_replay_scores_both_rounds_against_the_labels():
    calls = []
    with replay_provider(calls) as client:
        metrics = replay(SET, client)
    assert metrics['round1'] | {'disagreementsAtThreshold': None} == {
        'questions': 9, 'typeAgreement': round(8 / 9, 3), 'agreeAtThreshold': round(7 / 9, 3), 'confidentDisagreements': 1,
        'disagreementsAtThreshold': None}
    assert metrics['round1']['disagreementsAtThreshold'] == [
        {'id': 5, 'expected': 'legal_other', 'chosen': 'citizenship', 'confidence': 0.95, 'question': 'Export countries'}]
    assert metrics['round1ByKind']['inverted'] == {'questions': 1, 'typeAgreement': 1.0, 'agreeAtThreshold': 0.0, 'confidentDisagreements': 0}
    # Tree round 1, the single round, then round 2: every detail of each agreeing type
    # (3 + 3 + 1 + 1 + 2 + 2) and the deciding detail of the confident disagreement.
    assert [call['input'][0]['content'] for call in calls] == [question_tree.GUIDANCE, question_types.GUIDANCE, question_tree.DETAIL_GUIDANCE]
    assert len(calls[2]['questions']) == 13
    second = metrics['round2']
    assert second['judged'] == 12 and second['notStatedShare'] == round(4 / 12, 3)
    assert second['compared'] == 10 and second['detailAgreement'] == 0.6 and second['skippedExpectations'] == 0
    assert second['byDetail']['military_service.asks'] == {'judged': 1, 'notStatedShare': 0.0, 'compared': 1, 'detailAgreement': 1.0}
    # A detail that differs but reaches the same final type is marked as agreeing in the end.
    assert {(row['id'], row['detail'], row['chosen'], row['finalAgrees']) for row in second['disagreements']} == {
        (2, 'sponsorship.direction', 'needed', True), (3, 'link.site', 'website', False),
        (7, 'name.part', 'first', False), (8, 'name.form', 'legal', True)}


def test_the_replay_compares_where_each_mode_sends_every_field():
    with replay_provider([]) as client:
        final = replay(SET, client)['final']
    assert {key: final['tree'][key] for key in ('questions', 'agree', 'moreAsked', 'codeNotExpected', 'differentCode', 'undetermined')} == {
        'questions': 9, 'agree': 7, 'moreAsked': 0, 'codeNotExpected': 1, 'differentCode': 1, 'undetermined': 0}
    assert final['tree']['agreeShare'] == round(7 / 9, 3)
    # The single round: a type with the same rule agrees; an unsure one is asked.
    assert {key: final['single'][key] for key in ('agree', 'moreAsked', 'codeNotExpected', 'differentCode')} == {
        'agree': 4, 'moreAsked': 1, 'codeNotExpected': 4, 'differentCode': 0}
    assert final['pairs'] == {'agree/agree': 3, 'agree/codeNotExpected': 3, 'agree/moreAsked': 1,
                              'codeNotExpected/codeNotExpected': 1, 'differentCode/agree': 1}
    rows = {row['id']: row for row in final['differences']}
    assert sorted(rows) == [2, 3, 4, 5, 7]
    assert rows[7]['expected'] == ['last_name'] and rows[7]['tree'] == {'final': 'first_name', 'outcome': 'differentCode', 'type': 'name'}
    assert rows[2]['single'] == {'final': 'sponsorship', 'outcome': 'codeNotExpected', 'type': 'sponsorship'}
    assert rows[3]['expected'] == [None] and rows[3]['tree']['final'] == 'personal_website'
    assert final['tree']['byKind']['gap'] == {'questions': 2, 'agree': 1, 'moreAsked': 0, 'codeNotExpected': 1, 'differentCode': 0,
                                              'undetermined': 0, 'agreeShare': 0.5}


def test_an_expected_final_type_a_left_out_detail_decides_is_undetermined():
    label = lambda details: {'question': 'q', 'expected': {'type': 'sponsorship', 'details': details}}
    assert expected_final(label({'direction': 'whether sponsorship is needed'})) is None
    assert expected_final(label({'direction': 'whether they can work without sponsorship'})) == {None}
    assert expected_final(label({'direction': 'whether sponsorship is needed', 'time': 'now', 'country': 'United States'})) == {'sponsorship'}
    assert expected_final({'question': 'q', 'expected': {'type': 'other', 'details': {}}}) == {None}
    assert outcome_of('sponsorship', None) == 'undetermined'


def test_the_replay_command_reads_stdin_and_opens_no_database(tmp_path, monkeypatch):
    import jobs_radar.luna_screening as screening
    calls = []
    real = httpx.Client
    monkeypatch.setattr(screening, 'api_key', lambda: 'test-key')
    monkeypatch.setattr(httpx, 'Client', lambda **options: replay_provider(calls) if 'transport' not in options else real(**options))
    path = tmp_path / 'never.sqlite'
    metrics = run_cli(monkeypatch, '--db', str(path), 'question-tree-replay', stdin=json.dumps(SET))
    assert metrics['round1']['questions'] == 9 and len(calls) == 3
    assert not path.exists()
    unlabelled = [{key: item[key] for key in ('id', 'question', 'options') if key in item} for item in SET]
    compared = run_cli(monkeypatch, '--db', str(path), 'question-tree-replay', '--compare', stdin=json.dumps(unlabelled))
    assert compared['questions'] == 9 and compared['compared'] == 9 and len(calls) == 6
    assert not path.exists()
    assert set(metrics) == {'policy', 'round1', 'round1ByKind', 'round2', 'final'}
    assert set(metrics['policy']) == {'types', 'details', 'single', 'threshold'}


def test_the_replay_lists_the_fields_only_the_tree_asks_and_where_it_stopped():
    veteran_options = ['I identify as one or more of the classifications of protected veterans', 'I am not a veteran']
    items = [
        {'id': 'a', 'question': 'Your last name', 'kind': 'common', 'expected': {'type': 'name', 'details': {'part': 'last name', 'form': 'not stated'}}},
        {'id': 'b', 'question': 'Your first name', 'kind': 'common', 'expected': {'type': 'name', 'details': {'part': 'first name', 'form': 'not stated'}}},
        {'id': 'c', 'question': 'Relocation', 'kind': 'common',
         'expected': {'type': 'relocation', 'details': {'asks': 'willing to relocate', 'condition': 'no condition'}}},
        {'id': 'd', 'question': 'What is your veteran status?', 'options': veteran_options, 'control_type': 'select', 'kind': 'common',
         'expected': {'type': 'self_identification', 'details': {'item': 'protected veteran'}}}]
    types = {'Your last name': ('name', 0.8, {'name': 0.8, 'other': 0.2}), 'Your first name': ('name', 0.99), 'Relocation': ('relocation', 0.99),
             'What is your veteran status?': ('self_identification', 0.99)}
    details = {('Your first name', 'part'): ('first', 0.99), ('Your first name', 'form'): ('legal', 0.6, {'legal': 0.6, 'preferred': 0.4}),
               ('Relocation', 'asks'): ('assistance', 0.95), ('What is your veteran status?', 'item'): ('veteran', 0.95)}
    singles = {'Your last name': ('last_name', 0.99), 'Your first name': ('first_name', 0.99), 'Relocation': ('relocation', 0.97),
               'What is your veteran status?': ('veteran', 0.95)}
    with provider(types, details, None, singles) as client:
        final = replay(items, client)['final']
    # The extension answers a veteran question with protected-veteran options by that rule.
    assert final['pairs'] == {'agree/agree': 1, 'moreAsked/agree': 3}
    rows = {row['id']: row for row in final['treeAskedSingleFilled']}
    assert sorted(rows) == ['a', 'b', 'c']
    assert rows['a']['tree'] == {'type': 'name', 'confidence': 0.8, 'top': [['name', 0.8], ['other', 0.2]]}
    assert rows['a']['stuck'] == {'at': 'type'} and rows['a']['single'] == {'type': 'last_name', 'confidence': 0.99}
    assert rows['b']['stuck'] == {'at': 'detail', 'detail': 'name.form', 'choice': 'legal', 'groupConfidence': 0.6,
                                  'top': [['legal', 0.6], ['preferred', 0.4]]}
    assert rows['c']['stuck'] == {'at': 'map', 'details': {'asks': 'assistance', 'condition': 'not_stated'}}
    assert rows['c']['expected'] == ['relocation']
    assert rows['c']['labelDetails'] == {'asks': 'willing to relocate', 'condition': 'no condition'}


def test_a_field_the_extension_answers_by_its_exact_label_is_counted_apart():
    assert exact_label({'question': 'Veteran Status'}) and exact_label({'question': 'Preferred First Name*'})
    assert exact_label({'question': 'Portfolio (optional)', 'description': 'Portfolio'})
    assert not exact_label({'question': 'Portfolio URL'}) and not exact_label({'question': 'Veteran Status', 'description': 'Select one.'})
    items = [{'id': 'a', 'question': 'Veteran Status', 'kind': 'common', 'expected': {'type': 'self_identification', 'details': {'item': 'veteran status'}}},
             {'id': 'b', 'question': 'Your last name', 'kind': 'common',
              'expected': {'type': 'name', 'details': {'part': 'last name', 'form': 'not stated'}}}]
    types = {'Veteran Status': ('self_identification', 0.6), 'Your last name': ('name', 0.99)}
    with provider(types, {('Your last name', 'part'): ('last', 0.99)}, None, {'Your last name': ('last_name', 0.99)}) as client:
        final = replay(items, client)['final']
    assert final['tree']['questions'] == 1 and final['pairs'] == {'agree/agree': 1} and final['treeAskedSingleFilled'] == []
    assert final['exactLabels'] == {'questions': 1, 'items': [{'id': 'a', 'question': 'Veteran Status', 'tree': 'moreAsked', 'single': 'moreAsked'}]}


def test_the_unlabelled_comparison_reports_where_the_two_modes_send_each_field():
    items = [{'id': 1, 'question': 'Your last name', 'distinct_job_count': 40},
             {'id': 2, 'question': 'Portfolio URL', 'distinct_job_count': 31},
             {'id': 3, 'question': 'Are you a veteran or active member of the armed forces?', 'options': ['Yes', 'No'], 'distinct_job_count': 5},
             {'id': 4, 'question': 'Relocation', 'description': 'Are you local to or willing to relocate?', 'distinct_job_count': 3},
             {'id': 5, 'question': 'Why us?', 'distinct_job_count': 2},
             {'id': 6, 'question': 'LinkedIn URL', 'distinct_job_count': 50}]
    types = {'Your last name': ('name', 0.99), 'Portfolio URL': ('link', 0.99),
             'Are you a veteran or active member of the armed forces?': ('military_service', 0.97), 'Relocation': ('relocation', 0.99)}
    details = {('Your last name', 'part'): ('last', 0.99),
               ('Portfolio URL', 'site'): ('website', 0.56, {'website': 0.56, 'not_stated': 0.41, 'other_site': 0.03}),
               ('Relocation', 'asks'): ('willing_or_nearby', 0.95)}
    singles = {'Your last name': ('last_name', 0.99), 'Portfolio URL': ('personal_website', 0.96),
               'Are you a veteran or active member of the armed forces?': ('veteran', 0.95), 'Relocation': ('relocation', 0.93)}
    calls = []
    with provider(types, details, calls, singles) as client:
        result = compare(items, client)
    # The exact label is never judged; round 2 asks only the deciding details.
    assert len(calls) == 3 and len(calls[0]['questions']) == 5 and len(calls[2]['questions']) == 5
    assert {key: result[key] for key in ('questions', 'compared', 'same', 'sameCode', 'bothAsk', *('singleCodeTreeAsks', 'treeCodeSingleAsks', 'differentCode'))} == {
        'questions': 6, 'compared': 5, 'same': 2, 'sameCode': 1, 'bothAsk': 1,
        'singleCodeTreeAsks': 2, 'treeCodeSingleAsks': 0, 'differentCode': 1}
    assert result['exactLabels'] == {'questions': 1, 'items': [{'id': 6, 'question': 'LinkedIn URL'}]}
    assert result['jobs'] == {'sameCode': 40, 'bothAsk': 2, 'singleCodeTreeAsks': 36, 'treeCodeSingleAsks': 0, 'differentCode': 3}
    assert [(row['id'], row['difference']) for row in result['differences']] == [
        (2, 'singleCodeTreeAsks'), (3, 'singleCodeTreeAsks'), (4, 'differentCode')]
    portfolio = result['differences'][0]
    assert portfolio['single'] == {'type': 'personal_website', 'confidence': 0.96, 'final': 'personal_website'}
    assert portfolio['tree']['final'] is None and portfolio['tree']['route'] == {
        'at': 'detail', 'detail': 'link.site', 'choice': 'website', 'groupConfidence': 0.56,
        'top': [['website', 0.56], ['not_stated', 0.41], ['other_site', 0.03]]}
    relocation = result['differences'][2]
    assert relocation['tree']['final'] == 'relocation_or_nearby'
    assert relocation['tree']['route'] == {'at': 'map', 'details': {'asks': 'willing_or_nearby', 'condition': 'not_stated'}}
    assert relocation['description'] == 'Are you local to or willing to relocate?'


def test_a_provider_failure_in_round_two_keeps_round_one(tmp_path):
    store = Store(tmp_path / 'tree.sqlite')
    question_tree.set_enabled(store, True)

    def handler(request):
        body = json.loads(request.content)
        if body['input'][0]['content'] == question_tree.DETAIL_GUIDANCE: return httpx.Response(500, json={})
        return httpx.Response(200, json={'answers': [{'type': 'choice', 'name': q['name'], 'choice': 'phone', 'confidence': 0.99}
                                                     for q in body['questions']]})
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        try:
            question_tree.recognize(store, [field('a', 'Phone')], client)
            raise AssertionError('expected a provider failure')
        except question_tree.ScreeningError:
            pass
    assert rows(store) == {question_tree.TYPE_JUDGMENT: 1}
    with sqlite3.connect(store.path) as c:
        assert c.execute('SELECT choice FROM decisions').fetchone()[0] == 'phone'
