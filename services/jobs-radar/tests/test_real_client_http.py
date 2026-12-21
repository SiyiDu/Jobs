"""Request envelopes captured from current clients cross the real ASGI boundary."""
import copy
import json
from pathlib import Path
import subprocess
import time
import uuid

import pytest
from starlette.testclient import TestClient

from jobs_radar.answers import Answers
from jobs_radar.application_records import ApplicationRecords
from jobs_radar.board import Board
from jobs_radar.extension_sync import ExtensionSync, EXTENSION_ID
from jobs_radar.profiles import Profiles
from jobs_radar.server import create_server
from jobs_radar.store import Store
from test_profiles import profile
from test_store import observation


def capture_clients(data):
    script = Path(__file__).with_name('client-http-fixture.mjs')
    run = subprocess.run(['node', str(script)], input=json.dumps(data), text=True,
                         encoding='utf-8', capture_output=True, timeout=30, cwd=script.parent)
    assert run.returncode == 0, run.stderr
    return {row['scenario']: row for row in json.loads(run.stdout)}


@pytest.fixture
def clients(tmp_path):
    store = Store(tmp_path / 'client-http.sqlite')
    url = observation()['apply_url']
    store.ingest('simplify:newgrad', [observation()], 'fixture')
    device = str(uuid.uuid4())
    pair = ExtensionSync(store).pair(device, EXTENSION_ID)
    profiles = Profiles(store)
    token = profiles.grant(device)
    saved = profiles.save(profile('Fixture'))
    data = {'device_id': device, 'receipt_token': pair['token'], 'profile_token': token,
            'profile_id': saved['id'], 'profile_version': saved['last_sync'], 'job_url': url}
    server = create_server(store, 'https://jobs.siyidu.com')
    with TestClient(server.streamable_http_app(), base_url='https://jobs.siyidu.com') as client:
        yield store, client, data, capture_clients(data)


def request(client, row, token=None, *, protocol=True):
    headers = dict(row['headers'])
    if token:
        headers['Authorization'] = 'Bearer ' + token
    if not protocol:
        headers = {k: v for k, v in headers.items() if k.lower() != 'x-jobs-protocol'}
    return client.request(row['method'], row['path'], headers=headers, json=row['body'])


def dump(store):
    with store.connect() as c:
        return list(c.iterdump())


def test_actual_receipt_proofs_preserve_attempt_error_confirmation_and_owner_undo(clients):
    store, client, data, rows = clients
    # The extension's own receipt envelope names the Profile version and resume.
    assert {key: rows['submit_attempt']['body'].get(key) for key in ('profile_version', 'resume_name', 'resume_sha256')} == {
        'profile_version': data['profile_version'], 'resume_name': 'fixture-resume.pdf', 'resume_sha256': 'ab' * 32}
    assert 'profile_version' not in rows['ats_confirmation']['body']
    for scenario, expected in [('submit_attempt', 'submitted'),
                               ('submit_validation_error', 'submitted_unconfirmed'),
                               ('ats_confirmation', 'submitted'), ('tracker_record', 'already_submitted')]:
        result = request(client, rows[scenario])
        assert result.status_code == 200, (scenario, result.text)
        assert result.json()['state'] == expected
        row = ApplicationRecords(store).list()['applications'][0]
        assert row['submission']['attempted_at']
        # The first receipt that names them is the record's snapshot; later receipts keep it.
        assert row['profileSnapshot'] == {'profileId': data['profile_id'], 'profileName': 'Fixture',
                                          'profileVersion': data['profile_version'], 'resumeName': 'fixture-resume.pdf',
                                          'resumeSha256': 'ab' * 32}
        if scenario == 'submit_validation_error':
            assert row['submission']['error']
        assert bool(row['submission']['confirmed_at']) == (scenario in {'ats_confirmation', 'tracker_record'})
    state = store.get_jobs([result.json()['job_id']])[0]
    Board(store).undo_submitted(state['id'], state['version'], 'fixture-undo')
    delayed = copy.deepcopy(rows['ats_confirmation'])
    delayed['body']['event_id'] = str(uuid.uuid4())
    delayed['body']['observed_at'] = '2020-01-01T00:00:00Z'
    ignored = request(client, delayed)
    assert ignored.status_code == 200 and ignored.json()['state'] == 'ignored_after_undo'
    assert ignored.json()['retryable'] is False
    assert store.get_jobs([state['id']])[0]['status'] == 'not_started'


def test_current_website_store_row_operations_progress_and_settings_cross_http(clients):
    store, client, data, rows = clients
    token = data['profile_token']
    for name in ['state-settings', 'application-create']:
        result = request(client, rows[name], token)
        assert result.status_code == 200, (name, result.text)
    row = ApplicationRecords(store).list()['applications'][0]
    data['application'] = row
    edits = capture_clients(data)
    for name in ['application-update', 'application-progress', 'application-delete']:
        before = dump(store)
        rejected = request(client, edits[name], token, protocol=False)
        assert rejected.status_code == 426
        assert dump(store) == before
        result = request(client, edits[name], token)
        assert result.status_code == 200, (name, result.text)
        if name == 'application-update':
            assert ApplicationRecords(store).list()['applications'][0]['jobTitle'] == 'Updated Fixture Engineer'
        if name == 'application-progress':
            assert ApplicationRecords(store).list()['applications'][0]['progress']['round'] == 1
    assert ApplicationRecords(store).list()['applications'] == []


@pytest.mark.parametrize('owner_edit', ['application-update', 'application-progress'])
def test_later_receipt_cannot_restore_undo_permission_after_an_owner_edit(clients, owner_edit):
    store, client, data, rows = clients
    first = request(client, rows['submit_attempt'])
    assert first.status_code == 200
    job_id = first.json()['job_id']
    with store.connect() as c:
        original_undo = dict(c.execute('SELECT * FROM owner_submission_undo WHERE job_id=?',(job_id,)).fetchone())
    data['application'] = ApplicationRecords(store).list()['applications'][0]
    edit = capture_clients(data)[owner_edit]
    assert request(client, edit, data['profile_token']).status_code == 200
    assert request(client, rows['ats_confirmation']).status_code == 200
    with store.connect() as c:
        undo = dict(c.execute('SELECT * FROM owner_submission_undo WHERE job_id=?',(job_id,)).fetchone())
    assert undo == original_undo
    state = store.get_jobs([job_id])[0]
    before = dump(store)
    with pytest.raises(ValueError, match='投递记录已更新'):
        Board(store).undo_submitted(job_id, state['version'], 'blocked-stale-undo')
    assert dump(store) == before


def test_actual_answer_clients_reach_bound_profile_and_field_validator(clients, monkeypatch):
    store, client, _, rows = clients
    calls = []
    class Provider:
        async def post(self, url, json):
            content = json['input']
            data = __import__('json').loads(content[-1]['content'] if isinstance(content, list) else content)
            calls.append((json['model'], data))
            # The provider replies with one object per requested fieldId.
            result = {'answers': {f['fieldId']: {'value':'I enjoy building reliable services.',
                            'kind':'draft','reason':'Motivation draft.','jobSpecific':True,'signingDate':False} for f in data['fields']}}
            class Response:
                status_code = 200
                headers = {}
                def json(self):
                    return {'status': 'completed', 'output': [{'content': [{'type': 'output_text', 'text': __import__('json').dumps(result)}]}]}
            return Response()
    generate = Answers.generate
    async def local_provider(self, payload):
        return await generate(self, payload, client=Provider())
    monkeypatch.setattr(Answers, 'generate', local_provider)
    for name in ['answer-text', 'answer-fields']:
        assert rows[name]['body']['answerProtocol'] == 4
        response = request(client, rows[name])
        assert rows[name]['headers']['Prefer'] == 'wait=4'
        assert response.status_code == 200, response.text
        request_id = rows[name]['body']['requestId']
        status = response.json()
        assert client.get('/api/manage/answer/jobs', params={'id': request_id}, headers=rows[name]['headers']).json() == status
        assert status['state'] == 'completed', status
        if name == 'answer-fields':
            row = status['result']['answers'][0]
            assert row['kind'] == 'draft', row
            assert row['value'] == 'I enjoy building reliable services.'
            assert row['reason']=='Motivation draft.' and not row['questionZh'] and not row['answerZh']
            assert row['binding']['profileId'] == rows[name]['body']['profileId']
        else:
            assert status['result']['text'] == 'I enjoy building reliable services.'
    assert [model for model, _ in calls] == ['gpt-6-luna','gpt-6.1-terra'] * 2
    assert all('Name: Fixture' in calls[i][1]['profile'] for i in (0,2))
    assert calls[2][1]['formContext'] == [{'question': 'First name', 'answer': 'Fixture'}]
    draft_input = calls[3][1]['fields'][0]
    assert draft_input['fieldId'] == 'motivation' and draft_input['relatedFormAnswers'] == []
    manual = rows['answer-text']
    response = request(client, manual | {'body': {**manual['body'],
        'requestId':str(uuid.uuid4()), 'additionalContext':json.dumps({'writingModel':'astra'})}})
    assert response.status_code == 200 and response.json()['state'] == 'completed'
    assert response.json()['result']['model'] == 'gpt-6.3-astra'
    assert [model for model, _ in calls[-2:]] == ['gpt-6-luna','gpt-6.3-astra']


def test_review_translation_reuses_the_original_question_and_never_answers_again(clients, monkeypatch):
    from jobs_radar import question_translation, answer_transport
    from test_decision_answers import Provider, YES_NO
    from test_answers import field
    store, client, data, rows = clients
    answer, review = rows['answer-fields'], rows['review-translations']
    fields = [field(f'q{i}', question=f'Question {i}?') for i in range(30)]
    answer['body']['fields'] = fields
    provider = Provider({f'q{i}': {'choice': 'c1', 'confidence': .62 if i == 0 else .99} for i in range(30)},
                        translations={'q0': YES_NO, 'q1': YES_NO})
    generate = Answers.generate
    async def local_provider(self, payload):
        return await generate(self, payload, client=provider)
    async def local_translation(_, payload):
        return await answer_transport.request_json(provider, payload)
    monkeypatch.setattr(Answers, 'generate', local_provider)
    monkeypatch.setattr(question_translation, 'request_json', local_translation)
    monkeypatch.setattr(question_translation, 'api_key', lambda: 'fixture')
    first = request(client, answer)
    assert first.status_code == 200 and first.json()['state'] == 'completed', first.text
    results = first.json()['result']['answers']
    assert results[0]['kind'] == 'unknown' and all(item['value'] == 'y' for item in results[1:])
    assert all(item['translationJob'] == answer['body']['requestId'] for item in results)
    assert [kind for kind, _ in provider.calls] == ['decisions']
    assert review['body'] == dict(requestId=first.json()['requestId'], fieldIds=['q0'],
                                   profileId=data['profile_id'], profileVersion=data['profile_version'])
    assert client.post(review['path'], json=review['body'], headers={'X-Jobs-Protocol':'2'}).status_code in (401, 403)
    for patch in [{'profileVersion':'other'}, {'profileId':str(uuid.uuid4())}, {'fieldIds':['q0','q0']},
                  {'fieldIds':[]}, {'fieldIds':['q0','invented']}, {'question':'do not translate submitted content'}]:
        assert request(client, review | {'body':review['body'] | patch}).status_code == 400
    assert len(provider.calls) == 1
    response = request(client, review)
    assert response.status_code == 200, response.text
    display = response.json()['translations']
    assert list(display) == ['q0'] and '「是（Yes）」（62%）' in display['q0']['reasonZh']
    assert set(display['q0']) == {'questionZh','optionsZh','reasonZh'}
    assert json.loads(provider.calls[-1][1]['input']) == [
        dict(fieldId='q0', question='Question 0?', description='', options=['No','Yes'])]
    # Only a deliberate expansion asks for a completed choice. No decision is repeated.
    expanded = request(client, review | {'body':review['body'] | {'fieldIds':['q1']}})
    assert expanded.json()['translations']['q1']['answerZh'] == '是'
    assert [kind for kind, _ in provider.calls] == ['decisions','translate','translate']
    assert request(client, answer).json() == first.json()
    assert len(provider.calls) == 3
    # A fresh batch can reuse the exact translation, including for a cached answer.
    for _ in range(100):
        if 'q1' in question_translation.remembered(store, fields): break
        time.sleep(.01)
    cached = request(client, answer | {'body':answer['body'] | {'requestId':str(uuid.uuid4())}}).json()['result']['answers']
    assert not cached[1]['answerZh']
    cached_review = review['body'] | {'fieldIds':['q1'], 'requestId':cached[1]['translationJob']}
    assert request(client, review | {'body':cached_review}).json()['translations']['q1']['answerZh']=='是'
    assert cached[2]['translationJob'] != first.json()['requestId']
    assert not any(kind == 'translate' for kind, _ in provider.calls[3:])
    provider.fail = 'translate'
    failed = request(client, review | {'body': review['body'] | {'fieldIds':['q2']}})
    assert failed.status_code == 200 and failed.json() == {'translations': {}}
    assert request(client, answer).json() == first.json()


def test_protocol_3_clients_still_start_answer_work(clients, monkeypatch):
    # An extension that is not yet reloaded keeps answering; it never gets stale-confirm answers.
    store, client, _, rows = clients
    received = []
    async def recorded(self, payload):
        received.append(payload['answerProtocol'])
        return {'answers': [], 'responseId': 'fixture', 'model': 'fixture', 'answerUsage': {}}
    monkeypatch.setattr(Answers, 'generate', recorded)
    row = copy.deepcopy(rows['answer-fields'])
    row['headers'].pop('Prefer')
    row['headers'].pop('X-Jobs-Translations')
    row['body'].update(answerProtocol=3, requestId=str(__import__('uuid').uuid4()))
    assert request(client, row).status_code == 202
    for _ in range(100):
        if received: break
        time.sleep(.01)
    assert received == [3]


@pytest.mark.parametrize('protocol', [2, 5, '4', True, None])
def test_unsupported_answer_protocol_never_starts_work(clients, protocol):
    store, client, _, rows = clients
    row = copy.deepcopy(rows['answer-fields'])
    row['body']['answerProtocol'] = protocol
    if protocol is None: del row['body']['answerProtocol']
    before = dump(store)
    assert request(client, row).status_code == 400
    assert dump(store) == before



@pytest.mark.parametrize('name', ['submit_attempt', 'submit_validation_error', 'ats_confirmation',
                                  'answer-text', 'answer-fields', 'state-settings', 'application-create'])
def test_identical_real_client_write_without_current_protocol_cannot_mutate(clients, name):
    store, client, data, rows = clients
    row = rows[name]
    token = data['profile_token'] if name in {'state-settings', 'application-create'} else None
    before = dump(store)
    result = request(client, row, token, protocol=False)
    assert result.status_code == 426, result.text
    assert result.json()['code'] == 'client_upgrade_required'
    assert dump(store) == before
