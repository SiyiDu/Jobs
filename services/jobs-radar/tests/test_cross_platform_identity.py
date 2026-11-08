import asyncio
import uuid

import httpx
import pytest

from jobs_radar import cross_platform_identity, sources
from jobs_radar.application_records import ApplicationRecords
from jobs_radar.board import Board
from jobs_radar.extension_sync import EXTENSION_ID, ExtensionSync
from jobs_radar.job_match import job_key
from jobs_radar.store import Store
from test_application_model_v2 import receipt
from test_store import observation


LEVER = 'https://jobs.lever.co/fixture/11111111-2222-3333-4444-555555555555'
ASHBY = 'https://jobs.ashbyhq.com/fixture/66666666-7777-8888-9999-aaaaaaaaaaaa'
ASHBY_ROW = observation('vanshb03', url=ASHBY + '/application?utm_source=fixture')


def submitted(store, url=LEVER):
    store.ingest('simplify:newgrad', [observation(url=url)], 'first')
    sync, device = ExtensionSync(store), str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    sync.receive(device, {**receipt('ats_confirmation'), 'job_url': url})
    return ApplicationRecords(store).list()['applications'][0]


def test_reviewed_mirror_inherits_the_original_receipt_on_upgrade_and_reimport(tmp_path, monkeypatch):
    store = Store(tmp_path / 'jobs.sqlite')
    original = submitted(store)
    store.ingest('vanshb03:newgrad', [ASHBY_ROW], 'before')
    alias_id = Board(store).list()['jobs'][0]['id']
    monkeypatch.setattr(cross_platform_identity, 'REVIEWED', ((ASHBY, LEVER, ('public-a', 'public-b')),))

    store = Store(store.path)
    for _ in range(2):
        assert not Board(store).list(status='unsubmitted')['jobs']
        job, = store.get_jobs([alias_id, original['job_id']])
        assert job['id'] == original['job_id'] and job['status'] == 'submitted'
        assert len(job['all_sources']) == 2
        resolved = ExtensionSync(store).resolve({'url': ASHBY_ROW['apply_url']})
        assert resolved['application']['id'] == original['id']
        assert resolved['application']['confirmed_at'] == original['submission']['confirmed_at']
        assert not resolved['queue']['allowed']
        assert set(resolved['identity_job_keys']) == {job_key(LEVER), job_key(ASHBY)}
        current, = ApplicationRecords(store).list()['applications']
        assert current['jobLink'] == original['jobLink']
        assert current['version'] == original['version']
        assert current['submission'] == original['submission']
        store.ingest('vanshb03:newgrad', [ASHBY_ROW], 'after')


def test_reviewed_mirror_leaves_two_independent_applications_held(tmp_path, monkeypatch):
    store = Store(tmp_path / 'jobs.sqlite')
    first = submitted(store)
    store.ingest('vanshb03:newgrad', [ASHBY_ROW], 'other')
    sync, device = ExtensionSync(store), str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    sync.receive(device, {**receipt('ats_confirmation'), 'job_url': ASHBY})
    monkeypatch.setattr(cross_platform_identity, 'REVIEWED', ((ASHBY, LEVER, ('public-a', 'public-b')),))

    store = Store(store.path)
    assert len(ApplicationRecords(store).list()['applications']) == 2
    assert ExtensionSync(store).resolve({'url': LEVER})['application']['id'] == first['id']
    assert ExtensionSync(store).resolve({'url': ASHBY})['application']['id'] != first['id']
    with store.connect() as c:
        assert not c.execute('SELECT 1 FROM job_aliases').fetchone()
        assert not c.execute('SELECT 1 FROM official_posting_aliases').fetchone()


@pytest.mark.parametrize('status,target,target_status,linked', [
    (308, LEVER, 200, True),
    (302, LEVER, 200, False),
    (301, LEVER, 404, False),
    (301, 'https://jobs.lever.co/fixture', 200, False),
    (301, 'https://jobs.lever.co.invalid/fixture/11111111-2222-3333-4444-555555555555', 200, False),
    (200, None, None, False),
])
def test_collector_checks_official_redirects_before_publishing(tmp_path, monkeypatch, status, target, target_status, linked):
    store = Store(tmp_path / 'jobs.sqlite')
    original = submitted(store)
    stream = next(s for s in sources.ACTIVE_STREAMS if s.id == 'vanshb03:newgrad')
    requests = []

    async def feed(client, stream, store=None):
        return [ASHBY_ROW]

    def respond(request):
        requests.append(str(request.url))
        if str(request.url) == ASHBY:
            return httpx.Response(status, headers={'location': target} if target else {})
        assert str(request.url) == LEVER
        return httpx.Response(target_status if target == LEVER else 200)

    client = httpx.AsyncClient(transport=httpx.MockTransport(respond))
    monkeypatch.setattr(sources, 'fetch_stream', feed)
    monkeypatch.setattr(sources, 'ACTIVE_STREAMS', (stream,))
    monkeypatch.setattr(sources.httpx, 'AsyncClient', lambda **kwargs: client)
    assert asyncio.run(sources.collect(store))[0]['ok']
    assert set(requests) == {ASHBY, LEVER}
    result = ExtensionSync(store).resolve({'url': ASHBY_ROW['apply_url']})
    waiting = Board(store).list(status='unsubmitted')['jobs']
    if linked:
        assert result['job_id'] == original['job_id'] and not result['queue']['allowed']
        assert not waiting
    else:
        assert result['job_id'] != original['job_id'] and not result['application']['submitted']
        assert [row['id'] for row in waiting] == [result['job_id']]


def test_old_applied_url_redirect_can_hide_new_active_mirror(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    original = submitted(store)
    store.ingest('simplify:newgrad', [{**observation(url=LEVER), 'active': False}], 'closed')

    def respond(request):
        if str(request.url) == LEVER:
            return httpx.Response(301, headers={'location': ASHBY})
        assert str(request.url) == ASHBY
        return httpx.Response(200)

    async def check():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
            return await cross_platform_identity.check_redirects(store, client, [ASHBY_ROW])

    store.ingest('vanshb03:newgrad', [ASHBY_ROW], 'mirror', redirects=asyncio.run(check()))
    assert not Board(store).list(status='unsubmitted')['jobs']
    assert ExtensionSync(store).resolve({'url': ASHBY})['application']['id'] == original['id']
