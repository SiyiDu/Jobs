import asyncio
import json
import time
import uuid

import pytest
from starlette.testclient import TestClient
from jobs_radar.answer_jobs import AnswerJobs
from jobs_radar.answers import Answers
from jobs_radar.store import Store
from jobs_radar.profiles import Profiles
from jobs_radar.extension_sync import ExtensionSync, EXTENSION_ID
from jobs_radar.server import create_server
from jobs_radar.web import WebAccess


class Provider:
    def __init__(self):
        self.calls = 0
        self.release = asyncio.Event()

    async def generate(self, payload):
        self.calls += 1
        await self.release.wait()
        return {'text': 'Confirmed fixture answer'}


def test_first_reply_does_not_wait_for_sqlite_writes(tmp_path):
    async def run():
        store = Store(tmp_path / 'fast.sqlite')
        provider = Provider()
        jobs = AnswerJobs(store, provider)
        payload = {'requestId': str(uuid.uuid4()), 'prompt': 'Fixture'}
        provider.release.set()
        with store.connect(True) as writer:
            writer.execute('UPDATE answer_jobs SET created=created')
            first = await asyncio.wait_for(jobs.start_async(payload, wait=4), 1)
            assert first['state'] == 'completed'
            assert first == await jobs.status_async(payload['requestId'])
            assert jobs.tasks and provider.calls == 1
        await asyncio.gather(*jobs.tasks.values())
        assert await AnswerJobs(store, provider).start_async(payload, wait=4) == first
        assert provider.calls == 1
    asyncio.run(run())


def test_timeout_and_disconnect_only_stop_the_waiter(tmp_path):
    async def run():
        provider = Provider()
        jobs = AnswerJobs(Store(tmp_path / 'slow.sqlite'), provider)
        payload = {'requestId': str(uuid.uuid4()), 'prompt': 'Fixture'}
        first = await jobs.start_async(payload, wait=0.02)
        assert first['state'] == 'pending'
        waiting = asyncio.create_task(jobs.start_async(payload, wait=4))
        retry = asyncio.create_task(jobs.start_async(payload, wait=4))
        await asyncio.sleep(0)
        waiting.cancel()
        with pytest.raises(asyncio.CancelledError):
            await waiting
        assert not retry.done() and await jobs.status_async(payload['requestId']) == first
        with pytest.raises(ValueError, match='其他题目'):
            await jobs.start_async({**payload, 'prompt':'Different'}, wait=4)
        provider.release.set()
        result = await asyncio.wait_for(retry, 1)
        assert result['state'] == 'completed' and provider.calls == 1
        assert result == await jobs.status_async(payload['requestId'])
        await asyncio.gather(*jobs.tasks.values())
    asyncio.run(run())


def test_slow_provider_is_cancelled_before_task_expiry_and_never_replayed(tmp_path, monkeypatch):
    monkeypatch.setattr('jobs_radar.answer_jobs.ANSWER_TIMEOUT_SECONDS', 0.01)
    async def run():
        cancelled = asyncio.Event()
        class SlowProvider(Provider):
            async def generate(self, payload):
                try:
                    return await super().generate(payload)
                finally:
                    cancelled.set()
        provider = SlowProvider()
        jobs = AnswerJobs(Store(tmp_path / 'timeout.sqlite'), provider)
        payload = {'requestId': str(uuid.uuid4()), 'prompt': 'Fixture question'}
        jobs.start(payload)
        await asyncio.gather(*jobs.tasks.values())
        result = jobs.status(payload['requestId'])
        assert cancelled.is_set()
        assert result['state'] == 'failed'
        assert '超时' in result['result']['error']
        assert jobs.start(payload) == result
        assert provider.calls == 1
    asyncio.run(run())


def test_status_does_not_expire_live_work_before_its_bounded_timeout_finishes(tmp_path):
    async def run():
        store = Store(tmp_path / 'live-timeout.sqlite')
        provider = Provider()
        jobs = AnswerJobs(store, provider)
        payload = {'requestId': str(uuid.uuid4()), 'prompt': 'Fixture question'}
        jobs.start(payload)
        with store.connect(True) as c:
            c.execute('UPDATE answer_jobs SET created=? WHERE id=?', (time.time()-121, payload['requestId']))
        # A polling request can run before the scheduled timeout callback. It
        # must not replace the live task's eventual result with an orphan error.
        assert jobs.status(payload['requestId'])['state'] == 'pending'
        provider.release.set()
        await asyncio.gather(*jobs.tasks.values())
        assert jobs.status(payload['requestId'])['state'] == 'completed'
    asyncio.run(run())


def test_duplicate_start_and_new_manager_recover_one_persisted_result(tmp_path):
    async def run():
        store = Store(tmp_path / 'answers.sqlite')
        provider = Provider()
        jobs = AnswerJobs(store, provider)
        payload = {'requestId': str(uuid.uuid4()), 'prompt': 'Fixture question'}
        assert jobs.start(payload)['state'] == 'pending'
        assert jobs.start(payload)['state'] == 'pending'
        restarted = AnswerJobs(store, provider)
        assert restarted.start(payload)['state'] == 'pending'
        await asyncio.sleep(0)
        assert provider.calls == 1
        with pytest.raises(ValueError, match='其他题目'):
            jobs.start({**payload, 'prompt': 'Different question'})
        provider.release.set()
        await asyncio.gather(*jobs.tasks.values())
        result = restarted.status(payload['requestId'])
        assert result['state'] == 'completed'
        assert result['result']['text'] == 'Confirmed fixture answer'
        assert restarted.start(payload) == result
        assert provider.calls == 1
    asyncio.run(run())


@pytest.mark.parametrize('crash', ['before', 'after', 'empty', 'damaged'])
def test_restart_either_side_of_database_commit_does_not_replay(tmp_path, crash):
    async def run():
        store, provider = Store(tmp_path / 'restart.sqlite'), Provider()
        provider.release.set()
        jobs = AnswerJobs(store, provider)
        payload = {'requestId':str(uuid.uuid4()), 'prompt':'Synthetic question'}
        # A crash can lose the whole in-memory write queue or only the unlink.
        if crash != 'after': jobs.behind.add = lambda write: None
        await asyncio.gather(*(jobs.start_async(payload) for _ in range(8)))
        await asyncio.gather(*jobs.tasks.values())
        result = await jobs.status_async(payload['requestId'])
        assert result['state'] == 'completed'
        digest = jobs._identify(payload)[2]
        receipt = jobs.receipts / (payload['requestId']+'.pending')
        if crash == 'after':
            assert not list(jobs.receipts.iterdir())
            receipt.write_text(digest)
        else:
            with store.connect(read_only=True) as c:
                assert not c.execute('SELECT 1 FROM answer_jobs').fetchone()
            assert receipt.read_text() == digest
            if crash == 'empty': receipt.write_bytes(b'')
            if crash == 'damaged': receipt.write_bytes(b'\xff'*100)
        restarted = AnswerJobs(store, provider)
        recovered = await restarted.status_async(payload['requestId'])
        if crash == 'after': assert recovered == result
        else: assert recovered['state'] == 'failed' and '中断' in recovered['result']['error']
        assert await restarted.start_async(payload) == restarted.start(payload) == recovered
        if crash in ('before', 'after'):
            with pytest.raises(ValueError, match='其他题目'):
                await restarted.start_async({**payload, 'prompt':'Different'})
        assert not list(restarted.receipts.iterdir()) and provider.calls == 1
    asyncio.run(run())


def test_interrupted_or_expired_tasks_are_not_silently_replayed(tmp_path):
    async def run():
        store = Store(tmp_path / 'answers.sqlite')
        provider = Provider()
        jobs = AnswerJobs(store, provider)
        payload = {'requestId': str(uuid.uuid4()), 'prompt': 'Fixture question'}
        jobs.start(payload)
        await asyncio.sleep(0)
        tasks = list(jobs.tasks.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks)
        assert jobs.status(payload['requestId'])['state'] == 'failed'
        assert jobs.start(payload)['state'] == 'failed'
        assert provider.calls == 1
        expired = str(uuid.uuid4())
        with store.connect(True) as c:
            c.execute('INSERT INTO answer_jobs VALUES(?,?,?,?,NULL)', (expired, 'fixture', time.time()-121, 'pending'))
        assert AnswerJobs(store, provider).status(expired)['state'] == 'failed'
        assert provider.calls == 1
    asyncio.run(run())


@pytest.mark.parametrize('request_id', [None, 0, {}, 'not-a-uuid'])
def test_invalid_ids_never_start_provider_work(tmp_path, request_id):
    jobs = AnswerJobs(Store(tmp_path / 'answers.sqlite'), Provider())
    with pytest.raises(ValueError):
        jobs.start({'requestId': request_id})
    assert jobs.tasks == {}


def test_async_routes_require_profile_auth_version_and_csrf_and_remove_sync_route(tmp_path, monkeypatch):
    calls = []
    async def generate(self, payload):
        calls.append(payload)
        return {'text': 'Fixture answer'}
    monkeypatch.setattr(Answers, 'generate', generate)
    store = Store(tmp_path / 'routes.sqlite')
    origin = 'https://radar.test'
    server = create_server(store, origin)
    device = str(uuid.uuid4())
    receipt = ExtensionSync(store).pair(device, EXTENSION_ID)
    token = Profiles(store).grant(device)
    headers = {'Authorization': 'Bearer '+token}
    route = '/api/manage/answer/jobs'
    payload = {'requestId': str(uuid.uuid4()), 'prompt': 'Fixture question', 'answerProtocol': 3,
               'profileId': str(uuid.uuid4()), 'profileVersion': 'fixture-version'}
    with TestClient(server.streamable_http_app(), headers={'X-Jobs-Protocol': '2'}, base_url=origin) as client:
        assert client.post(route, json=payload).status_code == 401
        assert client.get(route, params={'id': payload['requestId']}, headers={'Authorization': 'Bearer '+receipt['token']}).status_code == 401
        assert client.post(route, content='text', headers=headers).status_code == 415
        assert client.post(route, json={'long': 'x'*(2*1024*1024)}, headers=headers).status_code == 413
        assert client.post(route, json={'requestId': None}, headers=headers).status_code == 400
        session = client.get('/api/session').json()
        WebAccess(store, origin).approve(session['request_id'])
        assert client.post(route, json=payload, headers={'origin': 'https://evil.test'}).status_code == 403
        first = client.post(route, json=payload, headers=headers)
        assert first.status_code == 202
        for _ in range(10):
            result = client.get(route, params={'id': payload['requestId']}, headers=headers)
            if result.json()['state'] == 'completed':
                break
        assert result.json()['result']['text'] == 'Fixture answer'
        monkeypatch.setattr('jobs_radar.answer_jobs.MAX_PENDING_WRITES', 0)
        busy = client.post(route, json={**payload, 'requestId':str(uuid.uuid4())}, headers=headers)
        assert busy.status_code == 503 and busy.json()['retryable'] is True and '重试' in busy.json()['error']
        assert client.post(route, json=payload, headers=headers).json()['state'] == 'completed'
        assert len(calls) == 1
        assert client.post(route, json={**payload, 'prompt': 'Different'}, headers=headers).status_code == 400
        retired = client.post('/api/manage/answer', json={'prompt': 'Old client'}, headers=headers)
        assert retired.status_code == 426 and retired.json()['code'] == 'client_upgrade_required'
        assert len(calls) == 1


def test_large_choice_batch_reaches_answering_with_all_options_and_context(tmp_path, monkeypatch):
    from jobs_radar.field_answers import fields_input

    calls = []
    async def generate(self, payload):
        calls.append(fields_input(payload))
        return {'text': 'Fixture answer'}
    monkeypatch.setattr(Answers, 'generate', generate)
    store = Store(tmp_path / 'large-choices.sqlite')
    origin = 'https://radar.test'
    server = create_server(store, origin)
    device = str(uuid.uuid4())
    ExtensionSync(store).pair(device, EXTENSION_ID)
    headers = {'Authorization': 'Bearer '+Profiles(store).grant(device)}
    options = [{'value': f'Fixture institution {i}', 'label': f'Fixture institution {i}'} for i in range(5000)]
    field = {'fieldId': 'school', 'question': 'Current institution',
             'type': 'select-one', 'required': True, 'options': options}
    payload = {'requestId': str(uuid.uuid4()), 'profileId': str(uuid.uuid4()),
               'profileVersion': 'fixture-version', 'answerProtocol': 3,
               'fields': [field, {'fieldId': 'essay', 'question': 'Describe a project',
                                  'type': 'textarea', 'required': True}],
               'formDocument': {'version': 1, 'title': 'Fixture application',
                                'text': '申请说明' * 10000,
                                'fields': [{**field, 'options': options[:1000]}], 'truncated': True}}
    body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
    assert len(body) > 120000
    with TestClient(server.streamable_http_app(), headers={'X-Jobs-Protocol': '2'}, base_url=origin) as client:
        first = client.post('/api/manage/answer/jobs', content=body,
                            headers={**headers, 'Content-Type': 'application/json'})
        assert first.status_code == 202
        for _ in range(100):
            result = client.get('/api/manage/answer/jobs', params={'id': payload['requestId']}, headers=headers).json()
            if result['state'] != 'pending':
                break
        assert result['state'] == 'completed', result
        assert len(calls) == 1
        assert calls[0]['fields'][0]['options'] == options
        assert calls[0]['fields'][1]['fieldId'] == 'essay'
        assert calls[0]['formDocument']['text'] == payload['formDocument']['text']


@pytest.mark.parametrize('configured,concurrency', [(None,16), ('4',4), ('24',24)])
def test_requests_queue_at_configured_concurrency(tmp_path, monkeypatch, configured, concurrency):
    if configured is None: monkeypatch.delenv('JOBS_ANSWER_CONCURRENCY', raising=False)
    else: monkeypatch.setenv('JOBS_ANSWER_CONCURRENCY', configured)
    async def run():
        class Counted:
            active = maximum = calls = 0
            release = asyncio.Event()
            async def generate(self, payload):
                self.calls += 1; self.active += 1; self.maximum = max(self.maximum,self.active)
                try:
                    await self.release.wait()
                    return {'text':'fixture'}
                finally: self.active -= 1
        provider = Counted(); jobs = AnswerJobs(Store(tmp_path/'queue.sqlite'),provider)
        ids = [str(uuid.uuid4()) for _ in range(40)]
        for request_id in ids: assert jobs.start({'requestId':request_id,'prompt':'fixture'})['state']=='pending'
        for _ in range(10): await asyncio.sleep(0)
        assert provider.calls == concurrency and provider.active == concurrency
        assert all(jobs.status(request_id)['state']=='pending' for request_id in ids)
        provider.release.set(); await asyncio.gather(*list(jobs.tasks.values()))
        assert provider.calls == 40 and provider.maximum == concurrency and provider.active == 0
        assert all(jobs.status(request_id)['state']=='completed' for request_id in ids)
    asyncio.run(run())


@pytest.mark.parametrize('configured', ['0','-1','not-a-number'])
def test_invalid_concurrency_fails_at_startup(tmp_path, monkeypatch, configured):
    monkeypatch.setenv('JOBS_ANSWER_CONCURRENCY', configured)
    with pytest.raises(ValueError):
        AnswerJobs(Store(tmp_path/'invalid.sqlite'), Provider())


def test_timed_out_request_releases_its_slot_for_the_next_request(tmp_path, monkeypatch):
    monkeypatch.setenv('JOBS_ANSWER_CONCURRENCY', '1')
    monkeypatch.setattr('jobs_radar.answer_jobs.ANSWER_TIMEOUT_SECONDS', 0.01)
    async def run():
        class OneStalled:
            async def generate(self, payload):
                if payload['prompt'] == 'stalled': await asyncio.Event().wait()
                return {'text':'next completed'}
        jobs = AnswerJobs(Store(tmp_path/'stalled.sqlite'), OneStalled())
        first, second = str(uuid.uuid4()), str(uuid.uuid4())
        jobs.start({'requestId':first, 'prompt':'stalled'})
        jobs.start({'requestId':second, 'prompt':'next'})
        await asyncio.gather(*list(jobs.tasks.values()))
        assert jobs.status(first)['state'] == 'failed'
        assert jobs.status(second)['result']['text'] == 'next completed'
    asyncio.run(run())


def test_hourly_volume_does_not_reject_new_or_replay_existing_batches(tmp_path):
    async def run():
        store = Store(tmp_path/'quota.sqlite'); provider = Provider(); provider.release.set()
        jobs = AnswerJobs(store,provider)
        with store.connect(True) as c:
            c.executemany('INSERT INTO answer_jobs VALUES(?,?,?,?,NULL)',
                          [(str(uuid.uuid4()),'fixture',time.time(),'completed') for _ in range(600)])
        payload = {'requestId':str(uuid.uuid4()),'prompt':'fixture'}
        assert jobs.start(payload)['state']=='pending'
        assert jobs.start({'requestId':str(uuid.uuid4()),'prompt':'fixture'})['state']=='pending'
        await asyncio.gather(*list(jobs.tasks.values()))
        assert jobs.start(payload)['state']=='completed' and provider.calls==2
    asyncio.run(run())


def test_a_task_keeps_the_token_counts_of_its_provider_calls_and_nothing_else(tmp_path):
    import httpx
    from jobs_radar import decision_answers
    from jobs_radar.answer_transport import request_json
    choice = {'fieldId': 'eligible', 'question': 'Eligible?', 'description': '', 'type': 'radio',
              'options': [{'value': 'y', 'label': 'Yes'}, {'value': 'n', 'label': 'No'}]}
    secret = 'PRIVATE_APPLICANT_TEXT_DO_NOT_STORE'

    class Client:
        async def post(self, url, json):
            if url == decision_answers.ENDPOINT:
                return httpx.Response(200, json={'answers': [], 'usage': {'input_tokens': 900, 'output_tokens': 4, 'note': secret}})
            return httpx.Response(200, json={'status': 'completed', 'output': [{'content': [{'type': 'output_text', 'text': '{}'}]}],
                'usage': {'input_tokens': 5000, 'input_tokens_details': {'cached_tokens': 4096, 'cache_write_tokens': 0},
                          'output_tokens': 700, 'output_tokens_details': {'reasoning_tokens': 512}, 'total_tokens': '5700', 'note': secret}})

    class Answering:
        async def generate(self, payload):
            await request_json(Client(), {'model': 'gpt-6-luna', 'input': secret, 'text': {'format': {'name': 'job_answers'}}})
            await decision_answers.decide(Client(), 'gpt-6-luna', [choice], {'profile': secret})
            return {'answers': [], 'answerUsage': {'fieldCount': 2, 'cacheHits': 0, 'modelFields': 2, 'modelCalls': 2}}

    async def run():
        store = Store(tmp_path / 'tokens.sqlite')
        jobs = AnswerJobs(store, Answering())
        payload = {'requestId': str(uuid.uuid4()), 'prompt': 'Fixture'}
        assert (await jobs.start_async(payload, wait=4))['state'] == 'completed'
        await asyncio.gather(*jobs.tasks.values())
        with store.connect(read_only=True) as c:
            rows = c.execute("SELECT actor,payload FROM audit WHERE event='answer_tokens'").fetchall()
        assert len(rows) == 1 and secret not in rows[0]['payload']
        record = json.loads(rows[0]['payload'])
        assert record == {'requestId': payload['requestId'],
            'answerUsage': {'fieldCount': 2, 'cacheHits': 0, 'modelFields': 2, 'modelCalls': 2},
            'calls': [{'call': 'job_answers', 'model': 'gpt-6-luna', 'input': 5000, 'cached': 4096, 'cacheWrite': 0, 'output': 700, 'reasoning': 512},
                      {'call': 'decisions', 'model': 'gpt-6-luna', 'input': 900, 'output': 4}]}
    asyncio.run(run())


def test_a_task_without_provider_calls_keeps_no_token_record(tmp_path):
    async def run():
        store = Store(tmp_path / 'quiet.sqlite')
        provider = Provider()
        provider.release.set()
        jobs = AnswerJobs(store, provider)
        assert (await jobs.start_async({'requestId': str(uuid.uuid4()), 'prompt': 'Fixture'}, wait=4))['state'] == 'completed'
        await asyncio.gather(*jobs.tasks.values())
        with store.connect(read_only=True) as c:
            assert c.execute("SELECT count(*) FROM audit WHERE event='answer_tokens'").fetchone()[0] == 0
    asyncio.run(run())
