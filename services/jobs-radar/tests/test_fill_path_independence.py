"""Pages fill independently of each other and of the database's one writer.

Each test makes one thing stand still (a writer that keeps the database, a
provider that does not answer, workers that all wait) and requires every other
step of filling a page to answer promptly. The number of pages is never the
subject: what one page waits for must not be something another page holds."""
import asyncio
import logging
import sqlite3
import threading
import time
import uuid
from contextlib import closing, contextmanager

import httpx
import pytest

from jobs_radar import http_routes, question_types, request_budget
from jobs_radar import store as store_module
from jobs_radar.answer_jobs import AnswerJobs, AnswerQueueFull
from jobs_radar.answers import Answers
from jobs_radar.async_work import WriteBehind, run_outside, run_read, run_sync
from jobs_radar.client_protocol import CURRENT_HEADERS
from jobs_radar.extension_sync import EXTENSION_ID, ExtensionSync
from jobs_radar.profiles import Profiles
from jobs_radar.server import create_server
from jobs_radar.store import Store
from test_answers import field, setup
from test_ashby_identity import ORG, SLUG, row
from test_profiles import profile
from test_question_types import field as question, provider
from test_simple_answers import Client, answer
from test_store import observation

ORIGIN = 'https://radar.test'
# Far below any wait for the database (30 s) or a provider, with room for a busy test machine.
PROMPT = 3.0


@contextmanager
def held_writer(store):
    """Another process keeps the writer's turn. A due board refresh would make
    an ordinary connection ask for that turn too."""
    with closing(sqlite3.connect(store.path)) as db:
        db.execute("INSERT INTO board_refresh VALUES('synthetic-pending',0)")
        db.commit()
        db.execute('BEGIN IMMEDIATE')
        try:
            yield
        finally:
            db.execute("DELETE FROM board_refresh WHERE job_id='synthetic-pending'")
            db.commit()


@contextmanager
def waiting_workers(store, pool, count):
    """Every worker of a pool waits for the writer's turn."""
    loop = asyncio.get_running_loop()
    ready = asyncio.Event()
    barrier = threading.Barrier(count, action=lambda: loop.call_soon_threadsafe(ready.set), timeout=PROMPT)

    def wait_for_turn():
        barrier.wait()
        with closing(sqlite3.connect(store.path, timeout=20)) as waiter:
            waiter.execute('BEGIN IMMEDIATE')
    tasks = [asyncio.create_task(pool(wait_for_turn)) for _ in range(count)]
    yield ready, tasks


async def finished(jobs, request_id):
    for _ in range(600):
        shown = await asyncio.wait_for(jobs.status_async(request_id), PROMPT)
        if shown['state'] != 'pending':
            return shown
        await asyncio.sleep(.005)
    return shown


class Stub:
    def __init__(self):
        self.calls = 0

    async def generate(self, payload):
        self.calls += 1
        return {'text': 'Synthetic'}


def service(tmp_path):
    store = Store(tmp_path / 'service.sqlite')
    app = create_server(store, ORIGIN).streamable_http_app()
    extension, profiles = ExtensionSync(store), Profiles(store)
    device = str(uuid.uuid4())
    paired = extension.pair(device, EXTENSION_ID)
    manage = {'Authorization': 'Bearer ' + profiles.grant(device), **CURRENT_HEADERS}
    page = {'Authorization': 'Bearer ' + paired['token'], **CURRENT_HEADERS}
    return store, app, manage, page


def batch(text='Synthetic'):
    return {'requestId': str(uuid.uuid4()), 'prompt': text, 'answerProtocol': 3,
            'profileId': str(uuid.uuid4()), 'profileVersion': 'fixture-version'}


async def fill_one_page(client, manage, page, record, listed):
    """The requests one page makes to fill itself, each of which must answer promptly."""
    async def prompt(request):
        return await asyncio.wait_for(request, PROMPT)
    detail = await prompt(client.get('/api/extension/profiles/' + record['id'], headers=manage))
    assert detail.status_code == 200 and detail.json()['last_sync'] == record['last_sync']
    saved = await prompt(client.get('/api/manage/state?applications=0&keys=settings', headers=manage))
    assert saved.status_code == 200
    found = await prompt(client.post('/api/extension/resolve', json={'url': listed['url']}, headers=page))
    assert found.status_code == 200 and found.json()['state'] == 'matched' and found.json()['job_id'] == listed['id']
    payload = batch()
    started = await prompt(client.post('/api/manage/answer/jobs', json=payload, headers=manage))
    assert started.status_code == 202
    for _ in range(600):
        shown = await prompt(client.get('/api/manage/answer/jobs', params={'id': payload['requestId']}, headers=manage))
        if shown.json()['state'] != 'pending':
            break
        await asyncio.sleep(.005)
    assert shown.json()['state'] == 'completed' and shown.json()['result']['text'] == 'Synthetic'


def listed_job(store):
    store.ingest('simplify:newgrad', [observation()], 'fixture')
    return {'url': observation()['apply_url'], 'id': store.search()['jobs'][0]['id']}


@pytest.mark.usefixtures('model_only')
def test_a_batch_is_answered_and_read_back_while_a_writer_holds_the_database(tmp_path):
    answers, bound = setup(tmp_path)
    store, client = answers.store, Client([answer()])

    class Engine:
        async def generate(self, payload):
            return await answers.generate(payload, client)
    fields = {**bound, 'answerProtocol': 3, 'fields': [field()]}
    payload = {'requestId': str(uuid.uuid4()), **fields}

    async def exercise():
        jobs = AnswerJobs(store, Engine())
        with held_writer(store):
            assert (await asyncio.wait_for(jobs.start_async(payload), PROMPT))['state'] == 'pending'
            shown = await finished(jobs, payload['requestId'])
            assert shown['state'] == 'completed' and shown['result']['answers'][0]['value'] == 'y'
            assert len(client.calls) == 1
            # Nothing was written to get there.
            with store.connect(read_only=True) as c:
                assert not c.execute('SELECT 1 FROM answer_jobs').fetchone()
                assert not c.execute('SELECT 1 FROM simple_answer_cache').fetchone()
        await asyncio.gather(*list(jobs.tasks.values()))
        # The task's row and the answer's records followed once the writer left.
        with store.connect(read_only=True) as c:
            assert c.execute('SELECT state FROM answer_jobs').fetchone()[0] == 'completed'
        again = await answers.generate(fields, client)
        assert again['answerUsage']['cacheHits'] == 1 and len(client.calls) == 1
    asyncio.run(exercise())


def test_any_number_of_pages_start_and_finish_while_a_writer_holds_the_database(tmp_path):
    store = Store(tmp_path / 'pages.sqlite')

    async def exercise():
        engine = Stub()
        jobs = AnswerJobs(store, engine)
        payloads = [batch(f'Synthetic {index}') for index in range(50)]
        with held_writer(store):
            started = await asyncio.wait_for(asyncio.gather(*(jobs.start_async(p) for p in payloads)), PROMPT)
            assert all(row['state'] == 'pending' for row in started)
            shown = [await finished(jobs, p['requestId']) for p in payloads]
            assert all(row['state'] == 'completed' for row in shown) and engine.calls == 50
            # A page asking again meets its own task, not a second one.
            assert (await asyncio.wait_for(jobs.start_async(payloads[0]), PROMPT))['state'] == 'completed'
            assert engine.calls == 50
        await asyncio.gather(*list(jobs.tasks.values()))
        with store.connect(read_only=True) as c:
            assert c.execute("SELECT count(*) FROM answer_jobs WHERE state='completed'").fetchone()[0] == 50
        # A later process finds every task finished and runs none again.
        later = AnswerJobs(store, engine)
        again = [await later.start_async(p) for p in payloads]
        assert all(row['state'] == 'completed' for row in again) and engine.calls == 50
    asyncio.run(exercise())


@pytest.mark.parametrize('limit', ['tasks', 'writes'])
def test_backlog_only_defers_new_requests_until_the_writer_catches_up(tmp_path, monkeypatch, limit):
    store, engine = Store(tmp_path / 'backlog.sqlite'), Stub()
    async def exercise():
        jobs = AnswerJobs(store, engine)
        if limit == 'tasks': jobs.limit = 1
        else: monkeypatch.setattr('jobs_radar.answer_jobs.MAX_PENDING_WRITES', 1)
        first, next_batch = batch(), batch()
        with held_writer(store):
            await jobs.start_async(first)
            result = await finished(jobs, first['requestId'])
            assert jobs.behind.pending == 1
            with pytest.raises(AnswerQueueFull): await jobs.start_async(next_batch)
            assert await jobs.start_async(first) == result
            assert await jobs.status_async(first['requestId']) == result and engine.calls == 1
        await asyncio.gather(*list(jobs.tasks.values()))
        assert jobs.behind.pending == 0
        await jobs.start_async(next_batch)
        await asyncio.gather(*list(jobs.tasks.values()))
        assert engine.calls == 2
    asyncio.run(exercise())


def test_polling_an_interrupted_legacy_job_does_not_fill_the_write_queue(tmp_path, monkeypatch):
    monkeypatch.setattr('jobs_radar.answer_jobs.MAX_PENDING_WRITES', 2)
    store, engine = Store(tmp_path / 'legacy.sqlite'), Stub()
    async def exercise():
        jobs, old, fresh = AnswerJobs(store, engine), batch(), batch()
        with store.connect(True) as c:
            c.execute("INSERT INTO answer_jobs VALUES(?,?,?,'pending',NULL)",
                      (old['requestId'], jobs._identify(old)[2], time.time()-121))
        with held_writer(store):
            for _ in range(3):
                assert (await jobs.status_async(old['requestId']))['state'] == 'failed'
                assert (await jobs.start_async(old))['state'] == 'failed'
            assert jobs.behind.pending == 0
            await jobs.start_async(fresh)
            assert (await finished(jobs, fresh['requestId']))['state'] == 'completed'
        await asyncio.gather(*list(jobs.tasks.values()))
        assert engine.calls == 1
    asyncio.run(exercise())


def test_a_database_kept_past_the_wait_delays_the_rows_once_and_never_a_result(tmp_path, monkeypatch, caplog):
    # A writer elsewhere keeps the database longer than a write waits for it.
    monkeypatch.setattr(request_budget, 'remaining', lambda default=30.0: .05)
    monkeypatch.setattr(WriteBehind, 'retry_seconds', .01)
    store = Store(tmp_path / 'kept.sqlite')

    async def exercise():
        engine = Stub()
        jobs = AnswerJobs(store, engine)
        payloads = [batch(f'Synthetic {index}') for index in range(12)]
        with held_writer(store):
            await asyncio.gather(*(jobs.start_async(p) for p in payloads))
            shown = [await finished(jobs, p['requestId']) for p in payloads]
            assert all(row['state'] == 'completed' for row in shown)
            await asyncio.sleep(.3)  # several waits for the database pass
            assert jobs.behind.queue or not jobs.behind.task.done()
            with store.connect(read_only=True) as c:
                assert not c.execute('SELECT 1 FROM answer_jobs').fetchone()
        await asyncio.wait_for(asyncio.gather(*list(jobs.tasks.values())), PROMPT)
        with store.connect(read_only=True) as c:
            assert c.execute("SELECT count(*) FROM answer_jobs WHERE state='completed'").fetchone()[0] == 12
    with caplog.at_level(logging.WARNING):
        asyncio.run(exercise())
    assert not [r for r in caplog.records if r.getMessage().startswith(('write_behind_dropped', 'write_behind_failed'))]


def test_a_page_fills_while_every_ordinary_worker_waits_for_the_writer(tmp_path, monkeypatch):
    async def generate(self, payload):
        return {'text': 'Synthetic'}
    monkeypatch.setattr(Answers, 'generate', generate)
    store, app, manage, page = service(tmp_path)
    record = Profiles(store).get(Profiles(store).save(profile())['id'])
    listed = listed_job(store)

    async def exercise():
        with held_writer(store), waiting_workers(store, run_sync, 8) as (ready, waiters):
            await asyncio.wait_for(ready.wait(), PROMPT)
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=ORIGIN) as client:
                await asyncio.gather(*(fill_one_page(client, manage, page, record, listed) for _ in range(20)))
        await asyncio.gather(*waiters)
    asyncio.run(exercise())


def test_a_provider_that_does_not_answer_holds_up_only_its_own_requests(tmp_path, monkeypatch):
    async def generate(self, payload):
        return {'text': 'Synthetic'}
    monkeypatch.setattr(Answers, 'generate', generate)
    store, app, manage, page = service(tmp_path)
    record = Profiles(store).get(Profiles(store).save(profile())['id'])
    listed = listed_job(store)
    answered, asked = threading.Event(), []

    def silent(store, fields, client=None):
        asked.append(fields[0]['fieldId'])
        answered.wait(20)
        return {fields[0]['fieldId']: {'type': None, 'confidence': 0.5}}
    monkeypatch.setattr(question_types, 'recognize', silent)

    async def exercise():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=ORIGIN) as client:
            recognitions = [asyncio.create_task(client.post('/api/manage/question-types', headers=manage,
                json={'fields': [question(f'q{index}', f'Synthetic question {index}')]})) for index in range(40)]
            try:
                for _ in range(600):
                    if len(asked) >= 16:
                        break
                    await asyncio.sleep(.005)
                assert len(asked) >= 16 and not any(task.done() for task in recognitions)
                await asyncio.gather(*(fill_one_page(client, manage, page, record, listed) for _ in range(20)))
            finally:
                answered.set()
            replies = await asyncio.wait_for(asyncio.gather(*recognitions), PROMPT)
            assert all(reply.status_code == 200 for reply in replies) and len(asked) == 40
    asyncio.run(exercise())


def test_a_new_judgment_is_returned_at_once_and_remembered_behind_the_reply(tmp_path, monkeypatch):
    store, app, manage, page = service(tmp_path)
    calls, fields = [], [question('a', 'Name of your university')]
    recognize = question_types._recognize
    client = provider({'Name of your university': ('school', 0.97)}, calls)
    monkeypatch.setattr(question_types, 'recognize', lambda store, fields, _=None: recognize(store, fields, client, False))

    async def exercise():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=ORIGIN) as http:
            ask = lambda: asyncio.wait_for(http.post('/api/manage/question-types', json={'fields': fields}, headers=manage), PROMPT)
            with held_writer(store):
                first = await ask()
                assert first.json() == {'types': {'a': {'type': 'school', 'confidence': 0.97}}}
                assert question_types.known(store, fields) is None
            for _ in range(600):
                if question_types.known(store, fields) is not None:
                    break
                await asyncio.sleep(.005)
            # A remembered judgment is read, also while a writer holds the database.
            with held_writer(store):
                assert (await ask()).json() == first.json()
            assert len(calls) == 1
    asyncio.run(exercise())
    client.close()


def test_full_judgment_cache_cannot_block_a_new_answer(tmp_path, monkeypatch):
    monkeypatch.setattr('jobs_radar.answer_jobs.MAX_PENDING_WRITES', 2)
    monkeypatch.setattr('jobs_radar.answer_timing.MAX_PENDING_JUDGMENTS', 2)
    async def generate(self, payload):
        return {'text': 'Synthetic'}
    monkeypatch.setattr(Answers, 'generate', generate)
    store, app, manage, _ = service(tmp_path)
    fields = [[question('a', f'Synthetic question {i}')] for i in range(4)]
    recognize = question_types._recognize
    async def exercise():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=ORIGIN) as http:
            with held_writer(store):
                for group in fields:
                    reply = await http.post('/api/manage/question-types', json={'fields':group}, headers=manage)
                    assert reply.status_code == 200 and 'a' in reply.json()['types']
                payload = batch()
                started = await http.post('/api/manage/answer/jobs', json=payload, headers=manage)
                assert started.status_code == 202
                for _ in range(600):
                    result = await http.get('/api/manage/answer/jobs', params={'id':payload['requestId']}, headers=manage)
                    if result.json()['state'] != 'pending': break
                    await asyncio.sleep(.005)
                assert result.json()['state'] == 'completed'
            # Only the first two judgments were retained. The answer still commits.
            for _ in range(600):
                with store.connect(read_only=True) as c:
                    saved = c.execute("SELECT state FROM answer_jobs WHERE id=?", (payload['requestId'],)).fetchone()
                if saved and question_types.known(store, fields[1]): break
                await asyncio.sleep(.005)
            assert saved and saved['state'] == 'completed'
            assert [bool(question_types.known(store, group)) for group in fields] == [True, True, False, False]
    with provider({}) as client:
        monkeypatch.setattr(question_types, 'recognize', lambda store, fields, _=None: recognize(store, fields, client, False))
        asyncio.run(exercise())


def test_a_page_with_nothing_new_is_only_read_and_one_with_something_to_record_takes_its_turn(tmp_path):
    store, app, manage, page = service(tmp_path)
    listed = listed_job(store)
    store.ingest('vanshb03:newgrad', [row(SLUG)], 'listed')
    sync = ExtensionSync(store)
    variant = {'url': ORG + '/application'}
    with held_writer(store):
        read = sync.resolve({'url': listed['url']}, reading=True)
        assert read['state'] == 'matched' and read['job_id'] == listed['id']
        # The other path of a listed posting has to be recorded before it can be matched.
        assert sync.resolve(variant, reading=True) is None
    comparable = lambda found: {**found, 'queue': {**found['queue'], 'checked_at': 0}}
    assert comparable(sync.resolve({'url': listed['url']})) == comparable(read)

    async def exercise():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=ORIGIN) as client:
            found = await client.post('/api/extension/resolve', json=variant, headers=page)
            assert found.status_code == 200 and found.json()['state'] == 'matched'
            return found.json()
    recorded = asyncio.run(exercise())
    # Once recorded, the same page is only read.
    with held_writer(store):
        assert comparable(sync.resolve(variant, reading=True)) == comparable(recorded)


def test_work_stuck_in_one_lane_leaves_the_other_lanes_free(tmp_path):
    release = threading.Event()

    async def exercise():
        stuck = [asyncio.create_task(pool(release.wait, 20)) for pool, count in ((run_sync, 12), (run_outside, 24))
                 for _ in range(count)]
        try:
            await asyncio.sleep(.05)
            assert await asyncio.wait_for(run_read(lambda: 'read'), PROMPT) == 'read'
            behind, written = WriteBehind(), []
            behind.add(lambda: written.append('row'))
            await asyncio.wait_for(behind.written(), PROMPT)
            assert written == ['row']
        finally:
            release.set()
        await asyncio.gather(*stuck)
    asyncio.run(exercise())


def test_the_log_names_the_writer_that_kept_the_database_and_the_one_that_waited(tmp_path, monkeypatch, caplog):
    store = Store(tmp_path / 'slow.sqlite')
    # Schema creation can itself be slow on a busy machine. Only the two
    # competing writes and the ordinary write below belong to this check.
    caplog.clear()
    monkeypatch.setattr(store_module, 'SLOW_WRITE_SECONDS', .05)
    holding = threading.Event()

    def long_ingest():
        with store.connect(True) as c:
            c.execute("INSERT INTO locks VALUES('synthetic','x',0)")
            holding.set()
            threading.Event().wait(.3)

    def short_update():
        with store.connect(True) as c:
            c.execute("DELETE FROM locks WHERE name='synthetic'")
    with caplog.at_level(logging.WARNING, logger='jobs_radar.store'):
        keeper = threading.Thread(target=long_ingest)
        keeper.start()
        holding.wait(PROMPT)
        short_update()
        keeper.join()
        with store.connect(True) as c:  # an ordinary write is not reported
            c.execute("INSERT INTO locks VALUES('quick','x',0)")
    lines = [record.getMessage() for record in caplog.records if record.getMessage().startswith('slow_write')]
    assert len(lines) == 2
    assert any('long_ingest' in line and 'held=0.3s' in line and 'waited=0.0s' in line for line in lines)
    assert any('short_update' in line and 'held=0.0s' in line and 'waited=0.0s' not in line for line in lines)


def test_the_log_names_a_slow_request_by_its_route_without_what_it_carried(tmp_path, monkeypatch, caplog):
    monkeypatch.setattr(http_routes, 'SLOW_REQUEST_SECONDS', 0)
    store, app, manage, page = service(tmp_path)
    request_id = str(uuid.uuid4())

    async def exercise():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=ORIGIN) as client:
            await client.get('/api/manage/answer/jobs', params={'id': request_id}, headers=manage)
    with caplog.at_level(logging.WARNING, logger='jobs_radar.http_routes'):
        asyncio.run(exercise())
    lines = [record.getMessage() for record in caplog.records if record.getMessage().startswith('slow_request')]
    assert len(lines) == 1 and lines[0].startswith('slow_request GET /api/manage/answer/jobs total=')
    assert 'waited_for_worker=' in lines[0] and request_id not in lines[0]
