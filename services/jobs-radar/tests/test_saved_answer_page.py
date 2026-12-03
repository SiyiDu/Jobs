"""答过的题 on the website: list, rescope, edit and delete saved person answers."""
import uuid
from datetime import datetime, timezone
import pytest
from starlette.testclient import TestClient
from jobs_radar.client_protocol import CURRENT_HEADERS
from jobs_radar.management import Management
from jobs_radar.profile_answers import ProfileAnswers, SavedAnswerRejected
from jobs_radar.profiles import ProfileConflict
from jobs_radar.saved_answers import SavedAnswers, request_context
from jobs_radar.server import create_server
from jobs_radar.web import WebAccess
from test_answers import setup, field, save
from test_answer_context import URL, OTHER, THIRD

def NOW():
    return datetime.now(timezone.utc).isoformat()


def row(key, url=URL, **patch):
    context = request_context({'jobUrl': url, 'jobCountry': 'US'})
    return {'key': key, 'question': field()['question'], 'response': 'Yes', 'origin': 'person', 'scope': 'company',
            'ruleVersion': 3, 'options': ['No', 'Yes'], 'jobKey': context['jobKey'], 'fromAutofill': True,
            'context': {**context, 'capturedAt': NOW()}} | patch


def store_rows(a, p, rows):
    key = 'jobsResponses:' + p['profileId']
    current = Management(a.store).snapshot(include_applications=False, keys=[key]).get(key, {'revision': 0})
    Management(a.store).write([{'key': key, 'revision': current['revision'], 'value': rows}], return_snapshot=False)


def test_listing_shows_scope_source_job_and_why_not_reused(tmp_path):
    a, p = setup(tmp_path)
    legacy = {'key': 'legacy', 'keywords': ['source'], 'response': 'Referral'}
    unscoped = {k: v for k, v in row('unscoped').items() if k != 'scope'}
    store_rows(a, p, [row('company'), unscoped, legacy, row('global', scope='global', via='review')])
    changed = save(a, p, employmentData={'eligibilityUS': True})
    listing = ProfileAnswers(a.store).listing(p['profileId'])
    assert listing['revision'] == 1 and listing['answerSince'] == changed['profileVersion']
    rows = {r['key']: r for r in listing['rows']}
    assert rows['company']['scope'] == 'company' and rows['company']['via'] == 'page'
    assert rows['company']['companyKey'] and rows['company']['options'] == ['No', 'Yes']
    assert rows['company']['reuse'] == {'direct': False, 'reasons': ['profile_changed'],
                                        'limits': ['country_bound', 'options_bound'], 'country': 'US'}
    assert rows['unscoped']['scope'] is None and 'job_only' in rows['unscoped']['reuse']['reasons']
    assert rows['legacy']['via'] == 'legacy' and rows['legacy']['keywords'] == ['source']
    assert rows['legacy']['reuse'] == {'direct': False, 'reasons': ['invalid_record']}
    assert rows['global']['via'] == 'review' and all(r['editable'] for r in listing['rows'])


def test_a_rename_keeps_listed_answers_directly_reusable(tmp_path):
    a, p = setup(tmp_path)
    store_rows(a, p, [row('company')])
    save(a, p, profileName='Renamed')
    assert ProfileAnswers(a.store).listing(p['profileId'])['rows'][0]['reuse'] == {
        'direct': True, 'reasons': [], 'limits': ['country_bound', 'options_bound'], 'country': 'US'}


def test_a_global_answer_without_a_country_or_options_has_no_reuse_limits(tmp_path):
    a, p = setup(tmp_path)
    context = row('global')['context'] | {'country': ''}
    store_rows(a, p, [{k: v for k, v in row('global', scope='global', context=context).items() if k != 'options'}])
    reuse = ProfileAnswers(a.store).listing(p['profileId'])['rows'][0]['reuse']
    assert reuse == {'direct': True, 'reasons': [], 'limits': []}


def test_edit_is_a_person_confirmation_and_keeps_history(tmp_path):
    a, p = setup(tmp_path); api = ProfileAnswers(a.store)
    store_rows(a, p, [row('company', origin='agent', answerZh='是', context={**row('c')['context'], 'capturedAt': '2026-01-01T00:00:00Z'})])
    edited = api.edit(p['profileId'], 'company', 1, response=' No ', scope='global')
    saved = edited['rows'][0]
    assert edited['revision'] == 2 and saved['scope'] == 'global' and saved['response'] == 'No'
    assert saved['origin'] == 'person' and saved['via'] == 'website' and saved['reuse']['direct'] is True
    assert 'answerZh' not in saved
    assert Management(a.store).history('jobsResponses:' + p['profileId'])[0]['value'][0]['response'] == 'Yes'
    # The answer service reuses the edited answer at another company.
    elsewhere = SavedAnswers(a.store, p['profileId'], p['profileVersion'], request_context({'jobUrl': THIRD, 'jobCountry': 'US'}))
    assert elsewhere.exact(field())['value'] == 'n' and elsewhere.exact(field())['stale'] is False
    assert api.edit(p['profileId'], 'company', 2, scope='company')['rows'][0]['scope'] == 'company'


def test_a_scope_change_alone_keeps_who_confirmed_the_answer_and_when(tmp_path):
    # Regression: narrowing a stale or agent answer made it a fresh person answer.
    a, p = setup(tmp_path); api = ProfileAnswers(a.store)
    old = {**row('c')['context'], 'capturedAt': '2026-01-01T00:00:00Z'}
    store_rows(a, p, [row('agent', origin='agent', context=old), row('stale', via='review', context=old)])
    save(a, p, employmentData={'eligibilityUS': True})
    narrowed = api.edit(p['profileId'], 'agent', 1, scope='job')['rows'][0]
    assert narrowed['scope'] == 'job' and narrowed['origin'] == 'agent'
    assert narrowed['capturedAt'] == '2026-01-01T00:00:00Z'
    assert 'not_person' in narrowed['reuse']['reasons']
    widened = api.edit(p['profileId'], 'stale', 2, scope='global')['rows'][1]
    assert widened['scope'] == 'global' and widened['origin'] == 'person' and widened['via'] == 'review'
    assert widened['capturedAt'] == '2026-01-01T00:00:00Z'
    assert 'profile_changed' in widened['reuse']['reasons']
    # Saving the answer itself, even unchanged, is the person's confirmation.
    confirmed = api.edit(p['profileId'], 'stale', 3, response='Yes')['rows'][1]
    assert confirmed['via'] == 'website' and confirmed['reuse']['direct'] is True


def test_a_company_exception_beats_the_global_answer_where_the_form_names_no_country(tmp_path):
    # Regression: only the global answer followed the country rule for forms
    # naming none, so there it filled over the company's own exception.
    a, p = setup(tmp_path)
    store_rows(a, p, [row('acme', response='Yes'),
                      row('global', THIRD, scope='global', response='No',
                          context={**row('x', THIRD)['context'], 'capturedAt': NOW()})])
    for country in ('US', ''):
        at_acme = SavedAnswers(a.store, p['profileId'], p['profileVersion'],
                               request_context({'jobUrl': OTHER, 'jobCountry': country})).exact(field())
        assert at_acme['value'] == 'y' and at_acme['savedKey'] == 'acme'
    elsewhere = SavedAnswers(a.store, p['profileId'], p['profileVersion'],
                             request_context({'jobUrl': THIRD, 'jobCountry': ''})).exact(field())
    assert elsewhere['value'] == 'n'


def test_a_scope_change_onto_another_answer_of_that_scope_asks_the_person_to_settle_it(tmp_path):
    # Regression: widening an older company answer to 所有公司 kept its
    # confirmation time, so a newer global answer still won, even at that company.
    a, p = setup(tmp_path); api = ProfileAnswers(a.store); pid = p['profileId']
    older = {**row('x')['context'], 'capturedAt': '2026-11-01T00:00:00Z'}
    store_rows(a, p, [row('acme', response='Yes', context=older),
                      row('global', THIRD, scope='global', response='No',
                          context={**row('x', THIRD)['context'], 'capturedAt': NOW()}),
                      row('same', OTHER, scope='job', response='No')])
    with pytest.raises(SavedAnswerRejected, match='所有公司已有另一个回答：No，请先修改或删除它'):
        api.edit(pid, 'acme', 1, scope='global')
    at_acme = lambda: SavedAnswers(a.store, pid, p['profileVersion'],
                                   request_context({'jobUrl': OTHER, 'jobCountry': 'US'})).exact(field())
    assert api.read(pid)['revision'] == 1 and at_acme()['savedKey'] == 'same'
    # The same answer is no conflict; a company's other job is the same company.
    assert api.edit(pid, 'same', 1, scope='global')['rows'][2]['scope'] == 'global'
    with pytest.raises(SavedAnswerRejected, match='本公司已有另一个回答：Yes'):
        api.edit(pid, 'same', 2, scope='company')


def test_edit_and_delete_reject_conflicts_ambiguity_and_impossible_scopes(tmp_path):
    a, p = setup(tmp_path); api = ProfileAnswers(a.store); pid = p['profileId']
    custom = request_context({'jobUrl': 'https://careers.example.org/jobs/1', 'jobCountry': 'US'})
    store_rows(a, p, [row('twin'), row('twin', url=OTHER),
                      row('custom', scope='job', jobKey=custom['jobKey'], context={**custom, 'capturedAt': NOW()}),
                      {'key': 'no-job', 'question': 'Legacy question', 'response': 'Yes'}])
    with pytest.raises(ProfileConflict):
        api.edit(pid, 'custom', 0, response='No')
    with pytest.raises(ProfileConflict):
        api.delete(pid, 'twin', 1)
    with pytest.raises(KeyError):
        api.delete(pid, 'missing', 1)
    with pytest.raises(SavedAnswerRejected):
        api.edit(pid, 'custom', 1, scope='company')
    with pytest.raises(SavedAnswerRejected):
        api.edit(pid, 'no-job', 1, scope='job')
    with pytest.raises(SavedAnswerRejected):
        api.edit(pid, 'custom', 1, response='  ')
    remaining = api.delete(pid, 'custom', 1)
    assert remaining['revision'] == 2 and [r['key'] for r in remaining['rows']] == ['twin', 'twin', 'no-job']
    assert [r['editable'] for r in remaining['rows']] == [False, False, True]


def test_routes_list_edit_delete_and_conflict(tmp_path):
    a, p = setup(tmp_path); origin = 'https://radar.test'; pid = p['profileId']
    key = 'question:are you legally authorized?|job:["jobs.ashbyhq.com","path","/example/first"]|person'
    store_rows(a, p, [row(key)])
    server = create_server(a.store, origin)
    with TestClient(server.streamable_http_app(), base_url=origin, headers=CURRENT_HEADERS) as c:
        path = f'/api/manage/profiles/{pid}/saved-answers'
        assert c.get(path).status_code == 401
        WebAccess(a.store, origin).approve(c.get('/api/session').json()['request_id'])
        listing = c.get(path).json()
        assert listing['revision'] == 1 and listing['rows'][0]['key'] == key
        from urllib.parse import quote
        item = path + '/' + quote(key, safe='')
        headers = {'origin': origin}
        conflict = c.patch(item, json={'expected_revision': 0, 'response': 'No'}, headers=headers)
        assert conflict.status_code == 409 and '刷新' in conflict.json()['error']
        assert c.patch(item, json={'expected_revision': 1, 'response': 'No', 'extra': 1}, headers=headers).status_code == 400
        rejected = c.patch(item, json={'expected_revision': 1, 'response': ' '}, headers=headers)
        assert rejected.status_code == 400 and rejected.json()['error'] == '请填写回答'
        edited = c.patch(item, json={'expected_revision': 1, 'response': 'No', 'scope': 'global'}, headers=headers).json()
        assert edited['revision'] == 2 and edited['rows'][0]['response'] == 'No' and edited['rows'][0]['scope'] == 'global'
        assert c.request('DELETE', path + '/missing', json={'expected_revision': 2}, headers=headers).status_code == 404
        deleted = c.request('DELETE', item, json={'expected_revision': 2}, headers=headers).json()
        assert deleted == {'revision': 3, 'answerSince': listing['answerSince'], 'rows': []}
        assert c.get(f'/api/manage/profiles/{uuid.uuid4()}/saved-answers').status_code == 404


def test_only_unique_nonempty_string_keys_are_editable_for_every_multiplicity(tmp_path, monkeypatch):
    from itertools import product

    a, p = setup(tmp_path)
    api = ProfileAnswers(a.store)
    for first, second in product(range(4), repeat=2):
        keys = ['a'] * first + [None, [], '', {}, 42] + ['b'] * second
        rows = [{'key': key, 'response': 'Yes'} for key in keys]
        monkeypatch.setattr(api, 'read', lambda pid: {'revision': 1, 'value': rows})
        actual = api.listing(p['profileId'])['rows']
        assert [r['editable'] for r in actual] == [
            isinstance(key, str) and bool(key) and keys.count(key) == 1 for key in keys]
