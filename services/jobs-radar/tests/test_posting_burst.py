"""Regression for a burst of different postings in a full catalogue."""
import asyncio
import json
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone

import httpx

from jobs_radar.answers import Answers
from jobs_radar.extension_sync import ExtensionSync
from jobs_radar.job_match import job_index, job_key, posting_ids, posting_key
from jobs_radar.profiles import Profiles
from test_fill_path_independence import ORIGIN, PROMPT, fill_one_page, profile, service
from test_store import observation


def catalogue(store):
    urls = [(
        f'https://job-boards.greenhouse.io/fixture/jobs/{6000000+i}',
        f'https://jobs.lever.co/fixture/{uuid.UUID(int=i+1)}',
        f'https://jobs.ashbyhq.com/fixture/{uuid.UUID(int=i+1)}',
        f'https://fixture.wd1.myworkdayjobs.com/en-US/Careers/job/City/Engineer_JR{6000000+i}',
    )[i % 4] for i in range(24)]
    store.ingest('simplify:newgrad', [{**observation(url=url), 'source_id': str(i)}
                                      for i, url in enumerate(urls)], 'fixture')
    with store.connect(True) as c:
        listed = [{'url': url, 'id': c.execute('SELECT id FROM jobs WHERE job_key=?',
                                               (job_key(url),)).fetchone()[0]} for url in urls]
        # Populate the indexed tables directly. No collector, network or personal records.
        rows = [(f'{i+100:024x}', f'["fixture.test","exact","/jobs/{i}","",""]')
                for i in range(24894 - len(listed))]
        c.executemany('INSERT INTO jobs(id,identity,job_key,first_seen,last_seen) VALUES(?,?,?,1,1)',
                      ((jid, key, key) for jid, key in rows))
        c.executemany('INSERT INTO application_links(job_id,job_key,updated) VALUES(?,?,1)', rows)
        c.executemany("INSERT INTO official_posting_aliases VALUES(?,?,'','',1)",
                      ((json.dumps(['fixture', 'alias', jid]), key) for jid, key in rows[:1243]))
        c.executemany("INSERT INTO workday_postings VALUES(?,?,'','','','','',1)",
                      ((key, key) for _, key in rows[-4835:]))
    return listed


def title_for(listed):
    return {'url': listed['url'], 'title': 'Observed title', 'title_source': 'existing_adapter',
            'observed_at': datetime.now(timezone.utc).isoformat()}


def test_first_affected_job_does_not_define_the_stream_start(tmp_path):
    store, *_ = service(tmp_path)
    with store.connect(True) as c:
        c.executemany("INSERT INTO observations VALUES('fixture',?,?, '{}',?,?,1)",
                      [('later', 'job-b', 20, 20), ('earlier', 'job-a', 10, 10)])
    with store.connect(True) as c:
        assert c.execute("SELECT first_seen FROM stream_starts WHERE stream='fixture'").fetchone()[0] == 10
        c.execute("DELETE FROM observations WHERE stream='fixture' AND source_id='earlier'")
    with store.connect(read_only=True) as c:
        assert c.execute("SELECT first_seen FROM stream_starts WHERE stream='fixture'").fetchone()[0] == 10


def test_different_postings_fill_while_titles_arrive(tmp_path, monkeypatch):
    async def generate(self, payload):
        return {'text': 'Synthetic'}
    monkeypatch.setattr(Answers, 'generate', generate)
    store, app, manage, page = service(tmp_path)
    record = Profiles(store).get(Profiles(store).save(profile())['id'])
    listed = catalogue(store)

    async def exercise():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=ORIGIN) as client:
            async def title(job):
                reply = await client.post('/api/extension/job-title', headers=page, json=title_for(job))
                assert reply.status_code == 200 and reply.json()['job_id'] == job['id']
            await asyncio.gather(*(fill_one_page(client, manage, page, record, job) for job in listed),
                                 *(title(job) for job in listed[::5]))
    asyncio.run(exercise())


def test_one_lookup_and_title_write_do_not_scan_the_catalogue(tmp_path, monkeypatch):
    store, app, _, page = service(tmp_path)
    listed = catalogue(store)
    with store.connect(True) as c:
        # Even a title-only refresh used to group *every* source record.
        c.execute("""INSERT INTO observations SELECT 'simplify:newgrad',id,id,'{}',1,1,1
                     FROM jobs WHERE job_key LIKE '%fixture.test%'""")
        c.execute('DELETE FROM board_refresh')
        index = job_index(c)
        for job in listed:
            key = posting_key(job['url'], c)
            assert posting_ids(c, key) == index[key] == {job['id']}

    # Deterministic work bound in addition to the wall-clock burst test.
    # Count SQLite VM instructions, including work done on transaction exit.
    steps = 0
    def meter():
        nonlocal steps
        steps += 1000

    connect = store.connect
    @contextmanager
    def measured(*args, **kwargs):
        with connect(*args, **kwargs) as c:
            c.set_progress_handler(meter, 1000)
            yield c
    monkeypatch.setattr(store, 'connect', measured)
    sync = ExtensionSync(store)
    for job in listed[:4]:
        steps = 0
        assert sync.resolve({'url': job['url']}, reading=True)['job_id'] == job['id']
        assert steps < 70000

    async def exercise():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=ORIGIN) as client:
            reply = await client.post('/api/extension/job-title', headers=page, json=title_for(listed[0]))
            assert reply.json()['changed']
    steps = 0
    asyncio.run(exercise())
    assert steps < 70000


def test_slow_posting_lookups_cannot_take_the_profile_workers(tmp_path, monkeypatch):
    store, app, manage, page = service(tmp_path)
    record = Profiles(store).save(profile())
    release = threading.Event()

    async def exercise():
        loop = asyncio.get_running_loop()
        saturated = asyncio.Event()
        started = 0

        def stalled(self, body, *, reading):
            nonlocal started
            with lock:
                started += 1
                if started == 4:
                    loop.call_soon_threadsafe(saturated.set)
            assert release.wait(15)
            return {'state': 'unmatched'}

        lock = threading.Lock()
        monkeypatch.setattr(ExtensionSync, 'resolve', stalled)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=ORIGIN) as client:
            pending = [asyncio.create_task(client.post('/api/extension/resolve', headers=page,
                       json={'url': f'https://fixture.test/{i}'})) for i in range(24)]
            try:
                await asyncio.wait_for(saturated.wait(), PROMPT)
                response = await asyncio.wait_for(client.get('/api/extension/profiles/' + record['id'],
                                                            headers=manage), PROMPT)
                assert response.status_code == 200 and response.json()['id'] == record['id']
                assert not any(task.done() for task in pending)
            finally:
                release.set()
                replies = await asyncio.gather(*pending)
            assert all(reply.status_code == 200 for reply in replies)
    asyncio.run(exercise())
