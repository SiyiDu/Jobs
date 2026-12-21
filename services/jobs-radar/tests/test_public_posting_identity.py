import asyncio
import json
import sqlite3
import time
import uuid

import httpx
import pytest

from jobs_radar.board import Board
from jobs_radar.extension_sync import ExtensionSync, EXTENSION_ID
from jobs_radar.job_match import job_key, posting_key
from jobs_radar.public_posting_identity import refresh, target
from jobs_radar.posting_keys import workday_endpoint, workday_official_key
from jobs_radar.store import Store
from jobs_radar.workday_identity import register as register_workday
from test_application_model_v2 import receipt
from test_store import observation


APPLE = 'https://jobs.apple.com/en-us/details/900123456'
ICIMS = 'https://careers-example.icims.com/jobs/12345/job'
INTERNAL = 'https://internal-example.icims.com/jobs/12345/engineer/job'
CUSTOM = 'https://careers.example.com/jobs/12345?icims=1'
PINPOINT_ID = '11111111-1111-4111-8111-111111111111'
PINPOINT = f'https://example.pinpointhq.com/en/postings/{PINPOINT_ID}?ats=pinpointhq'
PINPOINT_BRANDED = f'https://careers.example.com/en/postings/{PINPOINT_ID}'


def pinpoint(*, number=PINPOINT_ID, brand='careers.example.com'):
    identifier = {'@type': 'PropertyValue', 'name': 'Pinpoint Job Posting ID', 'value': number}
    posting = {'@type': 'JobPosting', 'title': 'Software Engineer', 'identifier': identifier}
    return (f'<head><link rel="canonical" href="https://example.pinpointhq.com/postings/{PINPOINT_ID}">'
            f'<link rel="alternate" type="application/rss+xml" href="https://{brand}/en/jobs.rss"></head>'
            '<script type="application/ld+json">' + json.dumps(posting) + '</script>')


def apple(number='900123456', position='900123456'):
    data = {'job': dict(positionId=position, reqId='PIPE-'+position,
                        jobNumber=number, postingTitle='Software Engineer')}
    return '<script>window.state = JSON.parse(' + json.dumps(json.dumps(data)) + ');</script>'


def icims(url=ICIMS, tenant='example', jid=12345):
    job = dict(jid=jid, title='Software Engineer', jobUrls=[{'url': url}])
    return (f'<link rel="stylesheet" href="https://cdn02.icims.com/platform/{tenant}.icims.com/icims2/servlet/icims2?module=AppInert&amp;action=renderDynamicPortalCss">'
            + '<script>var icimsSD = ' + json.dumps({'job': job}) + ';</script>')


def custom(link=ICIMS.replace('/12345/job', '/12345/login'), slug='12345'):
    return '<script>window.jobDescriptionConfig = ' + json.dumps({'job': {
        'slug': slug, 'ats_code': 'icims', 'apply_url': link}}) + ';</script>'


def add(store, urls):
    store.ingest('simplify:newgrad', [{**observation(url=u), 'source_id': str(i)} for i, u in enumerate(urls)], 'synthetic')


def run(store, handler, **kwargs):
    async def execute():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await refresh(store, client, **kwargs)
    return asyncio.run(execute())


def respond(request):
    url = str(request.url)
    if 'jobs.apple.com' in url:
        text = apple(url.rsplit('/', 1)[1])
    elif request.url.host == 'careers.example.com':
        text = custom()
    else:
        text = icims(url)
    return httpx.Response(200, text=text)


def test_eightfold_entry_inherits_the_verified_workday_submission(tmp_path):
    store = Store(tmp_path/'jobs.sqlite')
    entry = 'https://jobs.nvidia.com/careers/job/893397026205'
    workday = 'https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite/job/Santa-Clara/Engineer_JR2023495'
    other = workday.replace('JR2023495', 'JR2023496')
    add(store, [workday, entry + '?source=feed', other])
    board = Board(store)
    sync = ExtensionSync(store)
    matched = sync.resolve({'url': workday})
    board.mark_submitted(matched['job_id'], 0, 'synthetic receipt', 'eightfold-receipt')
    with store.connect(True) as c:
        verified = workday_endpoint(workday)
        register_workday(c, {**verified, 'canonical_key': workday_official_key(verified, 'JR2023495'),
                             'posting_id': 'fixture', 'title': 'Software Engineer',
                             'response_sha256': 'fixture', 'checked_at': time.time()})

    job = {'id': 893397026205, 'publicUrl': entry, 'atsJobId': 'JR2023495', 'displayJobId': 'JR2023495',
           'positionUserActions': {'applyAction': {'applyUrl': other + '/apply?source=Eightfold'}}}

    def handler(request):
        assert request.url.host == 'jobs.nvidia.com'
        assert request.url.path == '/api/pcsx/position_details'
        assert request.url.params['position_id'] == '893397026205'
        return httpx.Response(200, json={'status': 200, 'data': job})

    assert run(store, handler)['conflicts'] == 1
    assert board.list(status='not_started')['total'] == 2
    job['positionUserActions']['applyAction']['applyUrl'] = workday + '/apply?source=Eightfold'
    assert run(store, handler, urls=[entry + '?source=feed'], force=True)['merged'] == 1
    assert sync.resolve({'url': entry})['job_id'] == matched['job_id']
    assert not sync.resolve({'url': entry})['queue']['allowed']
    assert board.list(status='submitted')['total'] == 1
    assert board.list(status='not_started')['total'] == 1


@pytest.mark.parametrize('provider_status', [200, 301, 308])
def test_pinpoint_hosted_posting_joins_branded_sources_and_keeps_the_confirmed_job(tmp_path, provider_status):
    store = Store(tmp_path/'jobs.sqlite')
    unrelated = PINPOINT_BRANDED[:-1] + '2'
    same_uuid_other_employer = PINPOINT_BRANDED.replace('careers.example.com', 'careers.unrelated.com')
    add(store, [PINPOINT, PINPOINT_BRANDED, unrelated, same_uuid_other_employer])
    board = Board(store)
    sync = ExtensionSync(store)
    branded = sync.resolve({'url': PINPOINT_BRANDED})
    confirmed = board.mark_submitted(branded['job_id'], 0, 'synthetic official receipt', 'pinpoint-receipt')

    def handler(request):
        assert str(request.url) == PINPOINT.split('?')[0]
        if provider_status == 200:
            return httpx.Response(200, text=pinpoint())
        return httpx.Response(provider_status, headers={'Location': PINPOINT_BRANDED})

    result = run(store, handler)
    assert result['merged'] == result['verified'] == 1
    variants = [PINPOINT, PINPOINT_BRANDED, PINPOINT_BRANDED + '?ats=pinpointhq',
                PINPOINT_BRANDED.replace('/en/postings/', '/postings/')]
    for url in variants:
        resolved = sync.resolve({'url': url})
        assert resolved['job_id'] == confirmed['job_id'] and not resolved['queue']['allowed']
        assert {job_key(variant) for variant in variants} <= set(resolved['identity_job_keys'])
    add(store, [PINPOINT, PINPOINT_BRANDED, unrelated, same_uuid_other_employer, variants[2]])
    assert len(store.search()['jobs']) == 3
    assert board.list(status='submitted')['total'] == 1
    assert board.list(status='not_started')['total'] == 2
    assert run(store, handler)['checked'] == 0


@pytest.mark.parametrize('body', [pinpoint(number='22222222-2222-4222-8222-222222222222'),
    pinpoint().replace('example.pinpointhq.com', 'other.pinpointhq.com'),
    pinpoint().replace('application/rss+xml', 'text/html'),
    pinpoint(brand='other.pinpointhq.com')])
def test_pinpoint_requires_its_official_tenant_identity_and_custom_host(tmp_path, body):
    store = Store(tmp_path/'jobs.sqlite')
    add(store, [PINPOINT, PINPOINT_BRANDED])
    assert run(store, lambda r: httpx.Response(200, text=body))['unavailable'] == 1
    assert len(store.search()['jobs']) == 2


@pytest.mark.parametrize('status,location', [
    (302, PINPOINT_BRANDED), (301, PINPOINT_BRANDED[:-1] + '2'),
    (301, PINPOINT_BRANDED + '/applications/new'),
    (301, PINPOINT_BRANDED.replace('careers.example.com', 'other.pinpointhq.com')),
    (301, PINPOINT_BRANDED.replace('careers.example.com', '127.0.0.1')),
    (301, PINPOINT_BRANDED.replace('careers.example.com', 'careers.local')),
    (301, PINPOINT_BRANDED.replace('https:', 'http:')),
])
def test_pinpoint_rejects_unverified_redirects_without_following_them(tmp_path, status, location):
    store = Store(tmp_path/'jobs.sqlite')
    add(store, [PINPOINT, PINPOINT_BRANDED])
    def handler(request):
        assert str(request.url) == PINPOINT.split('?')[0]
        return httpx.Response(status, headers={'Location': location})
    assert run(store, handler)['unavailable'] == 1
    assert len(store.search()['jobs']) == 2


@pytest.mark.parametrize('urls', [[APPLE, APPLE+'-4321'], [ICIMS, INTERNAL], [ICIMS, CUSTOM]])
def test_merge_keeps_earliest_time_receipts_and_old_links(tmp_path, monkeypatch, urls):
    async def public(host): pass
    monkeypatch.setattr('jobs_radar.public_posting_identity.public_host', public)
    store = Store(tmp_path/'jobs.sqlite')
    add(store, urls)
    sync, device = ExtensionSync(store), str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    # The newer identity holds the receipt; the older one holds the first date.
    event = {**receipt('ats_confirmation'), 'job_url': urls[1]}
    sync.receive(device, event)
    with store.connect(True) as c:
        earlier = c.execute('SELECT job_id FROM observations WHERE source_id="0"').fetchone()[0]
        earliest = time.time()-3*86400
        c.execute('UPDATE jobs SET first_seen=? WHERE id=?', (earliest, earlier))
        c.execute('UPDATE observations SET first_seen=? WHERE job_id=?', (earliest, earlier))
        apps = [dict(r) for r in c.execute('SELECT * FROM applications ORDER BY job_id')]
        events = [dict(r) for r in c.execute('SELECT * FROM application_events ORDER BY event_key')]
    result = run(store, respond)
    assert result['merged'] == 1 and result['verified'] == 2
    with store.connect() as c:
        assert [dict(r) for r in c.execute('SELECT * FROM applications ORDER BY job_id')] == apps
        assert [dict(r) for r in c.execute('SELECT * FROM application_events ORDER BY event_key')] == events
        canonical = c.execute('SELECT canonical_id FROM job_aliases').fetchone()[0]
        assert c.execute('SELECT first_seen FROM jobs WHERE id=?', (canonical,)).fetchone()[0] == earliest
        assert c.execute('SELECT added_at FROM board_jobs WHERE job_id=?', (canonical,)).fetchone()[0] == earliest
    for url in urls:
        resolved = sync.resolve({'url': url})
        assert resolved['job_id'] == canonical and not resolved['queue']['allowed']
        assert {job_key(u) for u in urls} <= set(resolved['identity_job_keys'])
    add(store, urls)
    assert len(store.search()['jobs']) == 1
    assert Board(store).list(status='not_started')['total'] == 0
    assert run(store, respond)['checked'] == 0


def test_different_tenants_or_official_positions_never_merge(tmp_path):
    store = Store(tmp_path/'jobs.sqlite')
    other = ICIMS.replace('careers-example', 'careers-other')
    add(store, [ICIMS, other, APPLE, APPLE.replace('456', '457')])
    def handler(r):
        if 'apple' in r.url.host:
            number = r.url.path.rsplit('/', 1)[1]
            text = apple(number, number)
        else:
            text = icims(str(r.url), tenant='other' if 'other' in r.url.host else 'example')
        return httpx.Response(200, text=text)
    assert run(store, handler)['merged'] == 0
    assert len(store.search()['jobs']) == 4


def test_automatic_exclusion_on_new_alias_cannot_hide_existing_submission(tmp_path):
    store = Store(tmp_path/'jobs.sqlite'); add(store, [APPLE, APPLE+'-4321'])
    sync, device = ExtensionSync(store), str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    sync.receive(device, {**receipt('ats_confirmation'), 'job_url': APPLE})
    with store.connect(True) as c:
        newer = c.execute('SELECT job_id FROM observations WHERE source_id="1"').fetchone()[0]
        c.execute("INSERT INTO job_screening VALUES(?,'newgrad','trash','off_target_role','synthetic','[]','fp',?,?,1,0)",
                  (newer,time.time(),time.time()+86400))
        c.execute("INSERT INTO audit(job_id,event,actor,created,payload) VALUES(?,'screening','gpt-6-luna',?,?)",
                  (newer,time.time(),json.dumps([newer,'newgrad','trash'])))
    assert run(store, respond)['merged'] == 1
    assert Board(store).list(status='submitted')['total'] == 1
    assert Board(store).list(status='not_started')['total'] == 0


@pytest.mark.parametrize('text', [apple('900123456-4321', '900000000'),
    apple('900123456'), '<script>var job = {"positionId":"900123456"}</script>',
    apple('900123456-4321')*2, 'x'*(4*1024*1024+1)])
def test_missing_mismatched_ambiguous_or_large_evidence_stays_separate(tmp_path, text):
    store = Store(tmp_path/'jobs.sqlite')
    add(store, [APPLE+'-4321'])
    assert run(store, lambda r: httpx.Response(200, text=text))['unavailable'] == 1
    with store.connect() as c:
        assert posting_key(APPLE+'-4321', c) == job_key(APPLE+'-4321')


@pytest.mark.parametrize('body', [icims(jid=99999), icims(url=INTERNAL), icims(tenant='x')+icims(tenant='y')])
def test_icims_requires_exact_posting_and_unambiguous_backend(tmp_path, body):
    store = Store(tmp_path/'jobs.sqlite'); add(store, [ICIMS])
    assert run(store, lambda r: httpx.Response(200, text=body))['unavailable'] == 1


def test_changed_identity_keeps_original_binding(tmp_path):
    store = Store(tmp_path/'jobs.sqlite'); add(store, [ICIMS])
    assert run(store, respond)['verified'] == 1
    with store.connect() as c: before = posting_key(ICIMS, c)
    result = run(store, lambda r: httpx.Response(200, text=icims(tenant='other')), urls=[ICIMS], force=True)
    assert result['conflicts'] == 1
    with store.connect() as c: assert posting_key(ICIMS, c) == before


def test_custom_url_variants_get_bound_even_with_cached_fetch(tmp_path, monkeypatch):
    async def public(host): pass
    monkeypatch.setattr('jobs_radar.public_posting_identity.public_host', public)
    store = Store(tmp_path/'jobs.sqlite'); add(store, [CUSTOM])
    assert run(store, respond)['verified'] == 1
    add(store, [CUSTOM, CUSTOM+'&lang=en-us'])
    assert run(store, respond)['merged'] == 1
    assert len(store.search()['jobs']) == 1


@pytest.mark.parametrize('url', ['https://127.0.0.1/jobs/12345?icims=1',
    'https://user:secret@careers-example.icims.com/jobs/12345/job',
    ICIMS.replace('https:', 'http:'), ICIMS.replace('.com/', '.com:444/'),
    'https://careers-example.icims.com.evil.test/jobs/12345/job',
    ICIMS.replace('/12345/', '/%2e%2e/'), 'https://jobs.apple.com.evil.test/en-us/details/900123456'])
def test_unsafe_or_unsupported_url_is_not_a_target(url):
    assert target(url) is None


def test_custom_page_private_dns_is_not_requested(tmp_path, monkeypatch):
    async def private(host): raise ValueError('posting_host_not_public')
    monkeypatch.setattr('jobs_radar.public_posting_identity.public_host', private)
    store = Store(tmp_path/'jobs.sqlite'); add(store, [CUSTOM])
    def handler(r): pytest.fail('private URL fetched')
    assert run(store, handler)['unavailable'] == 1


@pytest.mark.parametrize('body', [custom(slug='99999'), custom(link='https://127.0.0.1/jobs/12345/job'),
                                 custom(link=ICIMS.replace('12345','99999'))])
def test_custom_page_must_embed_its_own_supported_posting(tmp_path, monkeypatch, body):
    async def public(host): pass
    monkeypatch.setattr('jobs_radar.public_posting_identity.public_host', public)
    store = Store(tmp_path/'jobs.sqlite'); add(store, [CUSTOM])
    def handler(r):
        assert r.url.host=='careers.example.com'
        return httpx.Response(200, text=body)
    assert run(store, handler)['unavailable']==1


def test_redirects_and_force_without_scope_are_rejected(tmp_path):
    store = Store(tmp_path/'jobs.sqlite'); add(store, [ICIMS])
    assert run(store, lambda r: httpx.Response(302,headers={'Location':'https://127.0.0.1'}))['unavailable']==1
    with pytest.raises(ValueError, match='explicit'):
        run(store, respond, force=True)


def test_official_title_slug_redirect_preserves_identity(tmp_path):
    store = Store(tmp_path/'jobs.sqlite'); add(store, [APPLE, APPLE+'-4321'])
    def handler(r):
        path = r.url.path
        if not path.endswith('/software-engineer'):
            return httpx.Response(301,headers={'Location':path+'/software-engineer'})
        return httpx.Response(200,text=apple(path.split('/')[-2]))
    result = run(store, handler)
    assert result['merged']==1 and result['verified']==2
    with store.connect() as c:
        assert all(r[0].endswith('/software-engineer') for r in c.execute('SELECT endpoint FROM official_posting_aliases'))


@pytest.mark.parametrize('location', ['https://evil.test/en-us/details/900123456',
    '/en-us/details/900999999/software-engineer', '/en-us/apply/900123456',
    'http://jobs.apple.com/en-us/details/900123456', APPLE])
def test_redirect_cannot_leave_public_posting_or_loop(tmp_path, location):
    store = Store(tmp_path/'jobs.sqlite'); add(store, [APPLE])
    fetched = []
    def handler(r):
        fetched.append(str(r.url))
        assert str(r.url)==APPLE
        return httpx.Response(301,headers={'Location':location})
    assert run(store, handler)['unavailable']==1
    assert len(fetched)<=4


def test_new_posting_precedes_cached_failures(tmp_path):
    store = Store(tmp_path/'jobs.sqlite'); add(store, [APPLE])
    run(store, lambda r: httpx.Response(500))
    with store.connect(True) as c: c.execute('UPDATE public_posting_checks SET checked_at=0')
    add(store, [APPLE, APPLE+'-4321'])
    requested = []
    def handler(r): requested.append(str(r.url)); return respond(r)
    assert run(store, handler, limit=1)['verified'] == 1
    assert requested == [APPLE+'-4321']


def test_collection_reconciles_public_posting_aliases(tmp_path, monkeypatch):
    from jobs_radar import sources
    store = Store(tmp_path/'jobs.sqlite')
    async def feed(client, stream, store=None):
        return [{**observation(url=u), 'source_id': str(i)} for i, u in enumerate([APPLE, APPLE+'-4321'])]
    monkeypatch.setattr(sources, 'fetch_stream', feed)
    monkeypatch.setattr(sources, 'ACTIVE_STREAMS', sources.ACTIVE_STREAMS[:1])
    client = httpx.AsyncClient(transport=httpx.MockTransport(respond))
    monkeypatch.setattr(sources.httpx, 'AsyncClient', lambda **kwargs: client)
    assert asyncio.run(sources.collect(store))[0]['ok']
    assert len(store.search()['jobs']) == 1


def test_url_inventory_preserves_oldest_date_without_sorting_large_payloads():
    from jobs_radar.posting_candidates import observed_urls
    with sqlite3.connect(':memory:') as c:
        c.execute('CREATE TABLE observations(payload TEXT,first_seen REAL)')
        c.executemany('INSERT INTO observations VALUES(?,?)', [
            (json.dumps({'apply_url': url, 'description': 'x'*100000}), seen)
            for url, seen in [(APPLE, 30), (None, 10), (APPLE, 20), (ICIMS, 40)]])
        statements = []
        c.set_trace_callback(statements.append)
        assert observed_urls(c) == {APPLE: 20, ICIMS: 40}
        c.set_trace_callback(None)
        # The production container has a 32 MiB /tmp. The inventory must stream
        # its projection rather than spill complete source JSON into a sorter.
        for statement in statements:
            plan = c.execute('EXPLAIN QUERY PLAN '+statement).fetchall()
            assert not any('TEMP B-TREE' in row[3] for row in plan)
