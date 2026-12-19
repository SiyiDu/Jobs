"""Source/receipt pairs: indexing can schedule a check, never prove a match."""
import asyncio
from collections import Counter
import json
import uuid

import httpx
import pytest

from jobs_radar import identity, public_posting_identity as public
from jobs_radar.application_records import ApplicationRecords
from jobs_radar.board import Board
from jobs_radar.job_match import job_key, posting_key
from jobs_radar.store import Store
from test_application_model_v2 import receipt
from test_greenhouse_identity import ATS, CUSTOM, FOREIGN, LEGACY, NUMBER, SCOPED, WRONG_TENANT, response, sync_device
from test_public_posting_identity import APPLE, ICIMS, add, apple, custom, icims, run
import test_dover_identity as dover
import test_workday_identity as wd


@pytest.mark.parametrize('region', ['', 'eu.', 'anz.'])
@pytest.mark.parametrize('order', ['site', 'ats'])
def test_no_legacy_embed_required_reingest_preserves_one_receipt(tmp_path, region, order):
    site = CUSTOM
    ats, embed = [u.replace('.greenhouse.io', '.' + region + 'greenhouse.io') for u in (ATS, SCOPED)]
    store = Store(tmp_path / 'jobs.db')
    sync, device = sync_device(store)
    urls = [site, ats] if order == 'site' else [ats, site]
    add(store, urls)
    old = sync.resolve({'url': site})['job_id']
    prior = sync.receive(device, {**receipt('ats_confirmation'), 'job_url': embed})
    assert old != prior['job_id']
    assert Board(store).list(status='not_started')['total'] == 1
    before = ApplicationRecords(store).list()['applications']
    assert run(store, response(location=embed))['merged'] == 1
    for _ in range(2):
        add(store, urls)
        assert run(store, lambda r: pytest.fail('cached pair fetched again'))['checked'] == 0
        assert Board(store).list(status='unsubmitted')['total'] == 0
        for url in [site, ats, embed]:
            result = sync.resolve({'url': url, 'website_job_id': old})
            assert result['job_id'] == prior['job_id']
            assert result['application']['confirmed'] and not result['queue']['allowed']
            assert job_key(LEGACY) not in result['identity_job_keys']
        assert [row['id'] for row in store.get_jobs([old])] == [prior['job_id']]
    assert [(a['id'], a['submission']) for a in before] == [
        (a['id'], a['submission']) for a in ApplicationRecords(store).list()['applications']]


@pytest.mark.parametrize('proof', ['submit_attempt', 'ats_confirmation'])
@pytest.mark.parametrize('external', [ATS, CUSTOM])
def test_receipt_first_without_legacy_is_not_promoted_or_duplicated(tmp_path, external, proof):
    store = Store(tmp_path / 'jobs.db')
    sync, device = sync_device(store)
    result = sync.receive(device, {**receipt(proof), 'job_url': external})
    incoming = CUSTOM if external == ATS else ATS
    add(store, [incoming])
    assert run(store, response())['verified'] == 1
    assert Board(store).list(status='unsubmitted')['total'] == 0
    for route in [ATS, SCOPED, CUSTOM]:
        job = sync.resolve({'url': route})
        assert job['application']['id'] == result['application_id']
        assert job['application']['confirmed'] == (proof == 'ats_confirmation')
        assert not job['queue']['allowed']
    assert len(ApplicationRecords(store).list()['applications']) == 1


def test_shared_number_is_only_a_candidate_and_every_tenant_has_its_own_scope(tmp_path):
    store = Store(tmp_path / 'jobs.db')
    add(store, [CUSTOM, FOREIGN, ATS, WRONG_TENANT, ATS.replace('.io/', '.io.example.org/')])
    def reply(request):
        if str(request.url) == SCOPED:
            return response()(request)
        assert request.url.params['for'] == 'example-labs'
        return httpx.Response(503)
    report = run(store, reply)
    assert (report['checked'], report['verified'], report['merged']) == (2, 1, 1)
    assert run(store, reply)['checked'] == 0
    with store.connect() as c:
        assert posting_key(CUSTOM, c) == posting_key(ATS, c)
        for wrong in [FOREIGN, WRONG_TENANT, LEGACY]:
            assert posting_key(wrong, c) == job_key(wrong)


@pytest.mark.parametrize('bad', [
    dict(board='unrelated'), dict(role_id='1234567002'), dict(public_url=FOREIGN),
    dict(public_url=CUSTOM + '&gh_jid=1234567002'), dict(board_url='https://different.test/jobs')])
def test_unverified_scoped_pair_stays_independent(tmp_path, bad):
    store = Store(tmp_path / 'jobs.db')
    add(store, [CUSTOM, ATS])
    report = run(store, response(**bad))
    assert report['unavailable'] == 1 and report['merged'] == 0
    assert Board(store).list(status='not_started')['total'] == 2


def test_repeated_parameter_requires_an_exact_provider_echo(tmp_path):
    store = Store(tmp_path / 'jobs.db')
    repeated = CUSTOM + '&gh_jid=' + NUMBER
    add(store, [CUSTOM, ATS])
    assert run(store, response(public_url=repeated))['unavailable'] == 1
    add(store, [repeated, ATS])
    assert run(store, response(public_url=repeated), urls=[repeated], force=True)['merged'] == 1


@pytest.mark.parametrize('suffix', ['', '?lang=en-us', '?icims=1&lang=en-us'])
def test_branded_portal_pairs_once_across_redirects_and_structured_data(tmp_path, monkeypatch, suffix):
    store = Store(tmp_path / 'jobs.db')
    url = 'https://careers.example.com/jobs/12345' + suffix
    add(store, [ICIMS, url])
    sync, device = sync_device(store)
    sync.receive(device, {**receipt('ats_confirmation'), 'job_url': ICIMS})
    async def trusted(host):
        assert host == 'careers.example.com'
    monkeypatch.setattr(public, 'public_host', trusted)
    visits = Counter()
    def handler(r):
        visits[str(r.url)] += 1
        if r.url.host == 'careers.example.com':
            if r.url.path == '/jobs/12345':
                return httpx.Response(302, headers={'Location': '/external/jobs/12345?icims=1'})
            assert r.url.path == '/external/jobs/12345'
            return httpx.Response(200, text=custom())
        assert r.url.host == 'careers-example.icims.com' and r.url.path == '/jobs/12345/job'
        page = icims().split('<script>')[0] + f'<head><link rel="canonical" href="{ICIMS}"></head>'
        data = json.dumps({'@type': 'JobPosting', 'title': 'Software Engineer', 'url': ICIMS})
        return httpx.Response(200, text=page + f'<script type="application/ld+json">{data}</script>')
    assert run(store, handler)['merged'] == 1
    assert sum(visits.values()) == len(visits) == 3
    assert not sync.resolve({'url': url})['queue']['allowed']
    assert Board(store).list(status='unsubmitted')['total'] == 0
    assert run(store, handler)['checked'] == 0


@pytest.mark.parametrize('destination', ['https://bad.test/portal/jobs/12345', '/portal/jobs/12346', '/login', '//127.0.0.1/jobs/12345'])
def test_portal_redirect_never_leaves_the_exact_public_posting(tmp_path, monkeypatch, destination):
    store = Store(tmp_path / 'jobs.db')
    add(store, ['https://careers.example.com/jobs/12345?icims=1'])
    async def public_dns(host): pass
    monkeypatch.setattr(public, 'public_host', public_dns)
    def handler(r):
        assert str(r.url) == 'https://careers.example.com/jobs/12345?icims=1'
        return httpx.Response(302, headers={'Location': destination})
    assert run(store, handler)['unavailable'] == 1


def test_position_expansion_must_be_authoritative_and_verified(tmp_path):
    store = Store(tmp_path / 'jobs.db')
    add(store, [APPLE, APPLE+'-1234'])
    def handler(r):
        if str(r.url) == APPLE:
            return httpx.Response(301, headers={'Location': APPLE+'-1234/engineer'})
        return httpx.Response(200, text=apple('900123456-1234'))
    assert run(store, handler)['merged'] == 1


def test_dover_branded_app_uses_only_the_official_domain(tmp_path):
    store = Store(tmp_path / 'jobs.db')
    def app(url):
        return url.replace('jobs.dover.com/', 'app.dover.com/apply/')
    dover.add(store, dover.BRANDED, app(dover.BRANDED), app(dover.FOREIGN))
    assert dover.verify(store)['merged'] == 1
    with store.connect() as c:
        assert posting_key(dover.BRANDED, c) == posting_key(app(dover.BRANDED), c)
        assert posting_key(app(dover.FOREIGN), c) == job_key(app(dover.FOREIGN))


@pytest.mark.parametrize('status,location,success', [
    (307, 'https://work.example.org/careers/job/123456', True),
    (301, 'https://work.example.org/careers/job/123457', False),
    (302, 'https://other.example.org/careers/job/123456', False),
    (301, 'https://work.example.org/careers/job/123456?redirect=x', False),
    (200, '', False)])
def test_redirect_requires_observed_destination_and_same_job_id(tmp_path, monkeypatch, status, location, success):
    store = Store(tmp_path / 'jobs.db')
    issuer = 'https://example.eightfold.ai/careers/job/123456'
    peer = 'https://work.example.org/careers/job/123456'
    add(store, [issuer, peer, peer.replace('work.', 'sibling.')])
    async def trusted(host): assert host == 'example.eightfold.ai'
    monkeypatch.setattr(public, 'public_host', trusted)
    def check(r):
        assert str(r.url) == issuer
        return httpx.Response(status, headers={'Location': location})
    assert run(store, check)['merged'] == int(success)
    assert run(store, check)['checked'] == 0
    with store.connect() as c:
        assert (posting_key(issuer, c) == posting_key(peer, c)) == success
        assert posting_key(issuer, c) != posting_key(peer.replace('work.', 'sibling.'), c)


UKG = 'https://recruiting2.ultipro.com/AB123/JobBoard/11111111-2222-3333-4444-555555555555/OpportunityDetail?opportunityId=00000000-1111-2222-3333-444444444444'
JAZZ = 'https://example.applytojob.com/apply/aBC1dEfGhi'
SMART = 'https://jobs.smartrecruiters.com/Example/123456789012'


@pytest.mark.parametrize('base,alias,distinct', [
    (UKG, UKG.lower(), [UKG.replace('AB123', 'AB124'), UKG.replace('3333-', '3334-'), UKG[:-1]+'3', UKG+'&opportunityId=1']),
    (JAZZ, JAZZ+'/Role-Title', [JAZZ.lower(), JAZZ.replace('example.', 'another.')]),
    (SMART, SMART.lower(), [SMART+'2', SMART.replace('Example', 'Example2')])])
def test_tenant_scoped_ids_collapse_only_the_same_posting(tmp_path, base, alias, distinct):
    store = Store(tmp_path / 'jobs.db')
    urls = [base, alias, *distinct]
    add(store, urls)
    sync, device = sync_device(store)
    prior = sync.receive(device, {**receipt('ats_confirmation'), 'job_url': alias})
    def fail(request): pytest.fail('stable ID requires no round trip')
    assert run(store, fail)['merged'] == 1
    add(store, urls)
    assert run(store, fail)['merged'] == 0
    assert Board(store).list(status='unsubmitted')['total'] == len(distinct)
    assert sync.resolve({'url': base})['application']['id'] == prior['application_id']


def test_requisition_suffix_only_prioritizes_the_cxs_check(tmp_path):
    store = Store(tmp_path / 'jobs.db')
    old, other = wd.url(req='ABC12345'), wd.url(req='ABC12345-1')
    add(store, [wd.url(req='AAA11111'), other, old])
    called = []
    def handler(r):
        req = r.url.path.rsplit('_',1)[-1]
        called.append(req)
        return httpx.Response(200, json=wd.response(req))
    report = wd.run(store, handler, limit=2)
    assert set(called) == {'ABC12345', 'ABC12345-1'}
    assert report['merged'] == 0


def test_scoped_variant_checks_preexisting_receipts_without_storing_tracking(tmp_path):
    store = Store(tmp_path / 'jobs.db')
    sync, device = sync_device(store)
    result = sync.receive(device, {**receipt('ats_confirmation'), 'job_url': JAZZ + '/Engineer'})
    add(store, [JAZZ + '?utm_campaign=fixture'])
    assert run(store, lambda r: pytest.fail('static variant fetched'))['variants'] == 1
    assert not Board(store).list(status='unsubmitted')['jobs']
    assert sync.resolve({'url': JAZZ})['application']['id'] == result['application_id']
    with store.connect() as c:
        assert all('utm_campaign' not in row[0] for row in c.execute('SELECT endpoint FROM official_posting_aliases'))


@pytest.mark.parametrize('other', [ICIMS.replace('12345', '54321'), ICIMS.replace('careers-', 'other-')])
def test_structured_posting_cannot_override_a_conflicting_portal(tmp_path, other):
    store = Store(tmp_path / 'jobs.db')
    add(store, [ICIMS])
    data = json.dumps({'@type': 'JobPosting', 'title': 'Software Engineer', 'url': other})
    page = (icims().split('<script>')[0] + f'<head><link rel="canonical" href="{other}"></head>'
            + f'<script type="application/ld+json">{data}</script>')
    assert run(store, lambda r: httpx.Response(200, text=page))['unavailable'] == 1
    with store.connect() as c:
        assert posting_key(ICIMS, c) == job_key(ICIMS)


def test_prior_alias_conflict_cannot_bridge_tenant_groups(tmp_path):
    store = Store(tmp_path / 'jobs.db')
    add(store, [JAZZ, JAZZ+'/Engineer'])
    with store.connect(True) as c:
        for raw, target in ((JAZZ, ATS), (JAZZ+'/Engineer', WRONG_TENANT)):
            public.register(c, dict(raw_key=job_key(raw), canonical_key=job_key(target),
                                    endpoint=target, response_sha256='fixture', checked_at=1))
    report = run(store, lambda r: pytest.fail('static variant fetched'))
    assert report['variant_conflicts'] == 1 and report['merged'] == 0
    with store.connect() as c:
        assert posting_key(JAZZ, c) != posting_key(JAZZ+'/Engineer', c)


def test_batch_projects_urls_once_and_never_queries_each_key(tmp_path, monkeypatch):
    store = Store(tmp_path / 'jobs.db')
    urls = [f'https://jobs.ashbyhq.com/acme/{uuid.UUID(int=i)}' for i in range(1, 101)]
    urls += [ATS.replace(NUMBER, str(i)) for i in range(1, 101)]
    calls = []
    from jobs_radar import posting_candidates
    original = posting_candidates.observed_urls
    def count(c):
        calls.append(True)
        return original(c)
    monkeypatch.setattr(posting_candidates, 'observed_urls', count)
    statements = []
    import sqlite3
    connect = sqlite3.connect
    def traced(*args, **kwargs):
        db = connect(*args, **kwargs)
        db.set_trace_callback(statements.append)
        return db
    monkeypatch.setattr(sqlite3, 'connect', traced)
    add(store, urls)
    assert sum(sql.startswith('SELECT id,job_key FROM jobs WHERE job_key IS NOT NULL') for sql in statements) <= 1
    assert sum('FROM official_posting_aliases WHERE raw_key=' in sql for sql in statements) < 5
    assert sum('FROM jobs WHERE job_key BETWEEN' in sql for sql in statements) < 5
    async def check():
        def fail(request): pytest.fail('no ambiguous links')
        async with httpx.AsyncClient(transport=httpx.MockTransport(fail)) as client:
            await identity.refresh_postings(store, client)
    asyncio.run(check())
    assert len(calls) == 1


@pytest.mark.parametrize('limit', [1, 200])
def test_verified_employer_detail_without_query_or_website_hint(tmp_path, monkeypatch, limit):
    store = Store(tmp_path / 'jobs.db')
    short = f'https://example.test/jobs/?gh_jid={NUMBER}'
    detail = f'https://example.test/jobs/{NUMBER}/role-title/'
    sync, device = sync_device(store)
    add(store, [short + '&utm_source=source', ATS])
    prior = sync.receive(device, {**receipt('ats_confirmation'), 'job_url': SCOPED})

    async def trusted(host):
        assert host == 'example.test'

    monkeypatch.setattr(public, 'public_host', trusted)
    calls = []
    def handler(request):
        calls.append(str(request.url))
        if str(request.url) == SCOPED:
            return response(public_url=short)(request)
        assert str(request.url) == short
        return httpx.Response(302, headers={'Location': f'/jobs/{NUMBER}/role-title/?utm_medium=campaign'})

    assert run(store, handler, limit=limit)['checked'] == min(limit, 2)
    assert run(store, handler, limit=limit)['checked'] == (1 if limit == 1 else 0)
    assert run(store, handler)['checked'] == 0
    assert calls == [SCOPED, short]
    resolved = sync.resolve({'url': detail}, reading=True)
    assert resolved['job_id'] == prior['job_id'] and resolved['application']['confirmed']
    assert not resolved['queue']['allowed']
    add(store, [short, detail, ATS])
    assert not Board(store).list(status='unsubmitted')['jobs']
    assert len(store.search()['jobs']) == 1
    assert sync.resolve({'url': detail + '?utm_campaign=foo'})['job_id'] == prior['job_id']
    assert sync.resolve({'url': detail.replace('role-title', 'other')})['state'] == 'unmatched'


@pytest.mark.parametrize('location', [
    '/jobs/', '/jobs/1234567002/role/', f'/jobs/{NUMBER}/role/?posting=other',
    f'https://different.test/jobs/{NUMBER}/role/', f'http://example.test/jobs/{NUMBER}/role/',
    f'/jobs/{NUMBER}/role/other/', f'/listing/{NUMBER}/role/'])
def test_detail_redirect_requires_same_https_directory_and_exact_job(tmp_path, monkeypatch, location):
    store = Store(tmp_path / 'jobs.db')
    short = f'https://example.test/jobs/?gh_jid={NUMBER}'
    add(store, [short])
    assert run(store, lambda r: pytest.fail('unverified board requested'))['checked'] == 0
    add(store, [short, ATS])
    async def trusted(host):
        assert host == 'example.test'
    monkeypatch.setattr(public, 'public_host', trusted)
    def handler(request):
        if str(request.url) == SCOPED:
            return response(public_url=short)(request)
        assert str(request.url) == short
        return httpx.Response(302, headers={'Location': location})
    result = run(store, handler)
    assert result['verified'] == 1 and result['unavailable'] == 1
    with store.connect(read_only=True) as c:
        assert c.execute('SELECT count(*) FROM official_posting_aliases').fetchone()[0] == 2


def test_screening_reads_only_the_batch_and_all_its_sources_once(tmp_path):
    from jobs_radar.screening import screen_titles
    from test_store import observation
    store = Store(tmp_path / 'jobs.sqlite')
    records = [{**observation(url=f'https://example.test/position/{i}'), 'source_id': str(i),
                'source_url': 'https://example.test/postings', 'degrees': ['PhD']} for i in range(80)]
    store.ingest('simplify:newgrad', records, 'first', scoped_only=True)
    # Another source changes the evidence. Only incoming job IDs may reopen.
    store.ingest('speedyapply:SWE:newgrad',
                 [{**r, 'source': 'speedyapply', 'degrees': ['BS', 'PhD']} for r in records], 'mixed')
    with store.connect(True) as c:
        ids = [r[0] for r in c.execute("SELECT job_id FROM job_screening WHERE state='trash' ORDER BY job_id")]
        assert len(ids) == len(records)
        c.execute("INSERT INTO audit(job_id,event,actor,created,payload) VALUES(?,'screening','owner',1,?)",
                  (ids[0], json.dumps([ids[0], 'newgrad'])))
        # Same job, other pool. The latest event for this pool must win.
        c.execute("INSERT INTO audit(job_id,event,actor,created,payload) VALUES(?,'screening','owner',1,?)",
                  (ids[1], json.dumps([ids[1], 'internship'])))
        statements = []
        c.set_trace_callback(statements.append)
        screen_titles(c, ids[:32] + ids[:2])
        c.set_trace_callback(None)
        reads = [s for s in statements if s.strip().upper().startswith('SELECT')]
        assert len(reads) == 1
        plan = [r[3] for r in c.execute('EXPLAIN QUERY PLAN ' + reads[0])]
        assert any('observations_job' in item for item in plan)
        assert any('audit_screening_job' in item for item in plan)
        assert not any('SCAN audit' in item for item in plan)
        assert {r[0] for r in c.execute("SELECT job_id FROM job_screening WHERE state='pending'")} == set(ids[1:32])
        assert not any(r[0] > 2 for r in c.execute('SELECT version FROM job_screening'))
        screen_titles(c, set())
        assert c.execute("SELECT count(*) FROM job_screening WHERE state='pending'").fetchone()[0] == 31
        screen_titles(c)
        assert [r[0] for r in c.execute("SELECT job_id FROM job_screening WHERE state='trash'")] == [ids[0]]


def test_screening_changed_reason_retains_both_audit_versions(tmp_path):
    from test_store import observation
    store = Store(tmp_path / 'jobs.sqlite')
    first = {**observation(), 'source_url': 'https://example.test/postings', 'degrees': ['PhD']}
    store.ingest('simplify:newgrad', [first], 'initial', scoped_only=True)
    second = {**first, 'degrees': ['BS'], 'locations': ['London, UK']}
    store.ingest('simplify:newgrad', [second], 'changed', scoped_only=True)
    store.ingest('simplify:newgrad', [second], 'repeated', scoped_only=True)
    with store.connect(read_only=True) as c:
        assert tuple(c.execute('SELECT state,reason,version FROM job_screening').fetchone()) == ('trash', 'non_us_only', 3)
        entries = [json.loads(r[0]) for r in c.execute("SELECT payload FROM audit WHERE event='screening' ORDER BY id")]
        assert [(r[2], r[3], r[7]) for r in entries] == [
            ('trash', 'phd', 0), ('pending', '', 1), ('trash', 'non_us_only', 2)]


def test_workday_wait_does_not_delay_other_provider_merges(tmp_path, monkeypatch):
    from jobs_radar import workday_identity
    store = Store(tmp_path / 'jobs.db')
    add(store, [CUSTOM, ATS, wd.url()])
    fetch = workday_identity.fetch
    ready = asyncio.Event()

    async def limited(client, target):
        await ready.wait()
        return await fetch(client, target)

    def provider(request):
        if str(request.url) == SCOPED:
            ready.set()
            return response()(request)
        assert str(request.url) == wd.endpoint(wd.url())['cxs_url']
        return httpx.Response(200, json=wd.response())

    async def execute():
        async with httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client:
            async with asyncio.timeout(3):
                return await identity.refresh_postings(store, client)

    monkeypatch.setattr(workday_identity, 'fetch', limited)
    reports = asyncio.run(execute())
    assert reports['workday']['verified'] == reports['public']['merged'] == 1
    assert len(store.search()['jobs']) == 2


SITE_A = 'https://jobs.jobvite.com/org/job/abCd1234'
SITE_B = 'https://jobs.jobvite.com/careers/job/abCd1234'


def site_page(site, *, job='abCd1234', req='3479', company='tenant01', division='west03', extra=''):
    return httpx.Response(200, text=f"""
        <script>function getCompanyId() {{ return '{company}'; }}</script>
        <script>function getSubsidiaryId() {{ return '{division}'; }}</script>
        <script>angular.module('preloadedData', []).constant('preloadedData', {{
            jobId: '{job}',
            jobReqId: '{req}',
            careersiteName: '{site}',
            {extra}
        }});</script>""")


@pytest.mark.parametrize('limit', [1, 200])
def test_jobvite_verified_requisition_across_career_sites(tmp_path, limit):
    store = Store(tmp_path / 'jobs.sqlite')
    sync, device = sync_device(store)
    add(store, [SITE_A, SITE_B + '/apply?source=board', SITE_B.replace('1234', '5678')])
    submitted = sync.receive(device, {**receipt('ats_confirmation'), 'job_url': SITE_A})
    seen = []
    def handler(request):
        seen.append(str(request.url))
        return site_page(request.url.path.split('/')[1])

    runs = [run(store, handler, limit=limit) for _ in range(3)]
    assert sorted(seen) == [SITE_B, SITE_A]
    assert sum(r['merged'] for r in runs) == 1
    match = sync.resolve({'url': SITE_B}, reading=True)
    assert match['application']['confirmed'] and match['job_id'] == submitted['job_id']
    assert not match['queue']['allowed'] and Board(store).list(status='unsubmitted')['total'] == 1
    assert {job_key(SITE_A), job_key(SITE_B)} <= set(match['identity_job_keys'])


@pytest.mark.parametrize('changes', [
    dict(company='tenant02'), dict(division='east09'), dict(req='991'), dict(job='abcd1234'),
    dict(site='other'), dict(extra="jobId: 'abCd1234',"), dict(req=''), dict(company=''),
])
def test_jobvite_portal_and_posting_disagreement_never_merges(tmp_path, changes):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, [SITE_A, SITE_B])
    def handler(request):
        if str(request.url) == SITE_A:
            return site_page('org')
        return site_page(**{'site': 'careers', **changes})

    assert not run(store, handler)['merged']
    assert Board(store).list(status='not_started')['total'] == 2


def test_jobvite_checks_also_find_application_first_links(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    sync, device = sync_device(store)
    add(store, [SITE_A])
    run(store, lambda r: pytest.fail('one portal is not a collision'))
    result = sync.receive(device, {**receipt('ats_confirmation'), 'job_url': SITE_B})
    assert Board(store).list(status='not_started')['total'] == 1
    assert run(store, lambda req: site_page(req.url.path.split('/')[1]))['verified'] == 2
    assert sync.resolve({'url': SITE_A})['application']['id'] == result['application_id']
    assert not Board(store).list(status='not_started')['total']


@pytest.mark.parametrize('title, slug', [('Software Engineer', 'software-engineer'),
                                       ("Master's Internship (USA)", 'masters-internship-usa')])
def test_denied_board_can_warn_on_exact_provider_detail_without_binding(tmp_path, monkeypatch, title, slug):
    store = Store(tmp_path / 'jobs.sqlite')
    sync, device = sync_device(store)
    short = f'https://example.test/jobs/?gh_jid={NUMBER}'
    detail = f'https://example.test/jobs/{NUMBER}/{slug}/'
    add(store, [short, ATS])
    old = sync.resolve({'url': short})['job_id']
    async def trusted(host):
        assert host == 'example.test'
    monkeypatch.setattr(public, 'public_host', trusted)

    def handler(request):
        if str(request.url) == SCOPED:
            html = response(public_url=short, board_url='https://example.test/jobs/')(request).text
            return httpx.Response(200, text=html.replace('Software Engineer', title))
        assert str(request.url) == short
        return httpx.Response(403)

    outcome = run(store, handler)
    assert outcome['verified'] == outcome['unavailable'] == outcome['guarded'] == 1
    assert sync.resolve({'url': detail}, reading=True)['state'] == 'unmatched'
    prior = sync.receive(device, {**receipt('ats_confirmation'), 'job_url': ATS})
    for hint in (None, old, prior['job_id']):
        found = sync.resolve({'url': detail + '?utm_source=test', 'website_job_id': hint}, reading=True)
        assert found['job_id'] == prior['job_id'] and found['matched_by'] == 'hint'
        assert found['application']['confirmed'] and not found['queue']['allowed']
        assert not found['removal']['allowed'] and 'identity_job_keys' not in found
    assert sync.resolve({'url': detail, 'website_job_id': '1' * 24}, reading=True)['state'] == 'unmatched'
    for invalid in (detail.replace(NUMBER, '1111111111'), detail.replace(slug, 'developer'),
                    detail + '?ref_job=1', detail.replace('jobs/', 'careers/'), detail.replace('https:', 'http:'),
                    detail.replace('example.test', 'www.example.test'), detail + '#unrelated'):
        assert sync.resolve({'url': invalid}, reading=True)['state'] == 'unmatched'
    with store.connect(read_only=True) as c:
        from jobs_radar.job_match import resolve
        assert posting_key(detail, c) == job_key(detail)
        assert resolve(c, detail, old) == ([], None)
    with store.connect(True) as c:
        c.execute('UPDATE greenhouse_detail_guards SET checked_at=0')
    assert sync.resolve({'url': detail}, reading=True)['state'] == 'unmatched'
    run(store, handler, urls=[short], force=True)
    assert sync.resolve({'url': detail}, reading=True)['application']['confirmed']
    run(store, lambda req: httpx.Response(302, headers={'Location': '/jobs/'}), urls=[short], force=True)
    assert sync.resolve({'url': detail}, reading=True)['state'] == 'unmatched'


@pytest.mark.parametrize('board, status', [('https://example.test/careers/', 403), ('https://example.test/jobs/', 404)])
def test_denial_guard_requires_the_providers_exact_board_and_role(tmp_path, monkeypatch, board, status):
    store = Store(tmp_path / 'jobs.sqlite')
    sync, device = sync_device(store)
    short = f'https://example.test/jobs/?gh_jid={NUMBER}'
    add(store, [short, ATS])
    sync.receive(device, {**receipt('ats_confirmation'), 'job_url': ATS})
    async def trusted(host):
        assert host == 'example.test'
    monkeypatch.setattr(public, 'public_host', trusted)
    def handler(request):
        if str(request.url) == SCOPED:
            return response(public_url=short, board_url=board)(request)
        return httpx.Response(status)
    assert run(store, handler)['unavailable'] == 1
    assert sync.resolve({'url': f'https://example.test/jobs/{NUMBER}/software-engineer/'})['state'] == 'unmatched'


PUBLIC_BOARD = 'https://careers.employer.com/us/en/job/Q426SWEI2'
OFFICIAL_APPLY = wd.url(req='Q426SWEI2-2') + '/apply'
SEQUENCE = 'EXEMPLARUSQ426SWEI2EXTERNALENUS'


def hosted_page(detail=PUBLIC_BOARD + '/Software-Engineer', identifier='Q426SWEI2', **fields):
    job = dict(ats='WORKDAY', siteType='external', jobId='Q426SWEI2', reqId='Q426SWEI2',
               jobRequisitionId='Q426SWEI2', applyUrl=OFFICIAL_APPLY, refNum='EXEMPLARUS', jobSeqNo=SEQUENCE)
    job.update(fields)
    ld = {'@type': 'JobPosting', 'identifier': {'@type': 'PropertyValue', 'value': identifier}}
    data = {'jobDetail': {'data': {'job': job}}}
    return (f'<head><link rel="canonical" href="{detail}"></head>'
            f'<script type="application/ld+json">{json.dumps(ld)}</script>'
            f'<script>phApp.ddo = {json.dumps(data)};</script>')


@pytest.fixture
def public_employer(monkeypatch):
    async def public_dns(host):
        assert host == 'careers.employer.com'
    monkeypatch.setattr(public, 'public_host', public_dns)


@pytest.mark.parametrize('style', ['direct', 'locale', 'sequence'])
def test_verified_ats_and_board_share_the_original_application(tmp_path, public_employer, style):
    store = Store(tmp_path / 'jobs.db')
    sync, device = sync_device(store)
    direct = PUBLIC_BOARD.replace('Q426SWEI2', SEQUENCE) if style == 'sequence' else PUBLIC_BOARD
    board = direct.replace('/us/', '/global/') if style == 'locale' else direct
    detail = direct + '/Software-Engineer'
    add(store, [board + '?utm_source=listing', OFFICIAL_APPLY])
    old = sync.resolve({'url': board})['job_id']
    prior = sync.receive(device, {**receipt('ats_confirmation'), 'job_url': OFFICIAL_APPLY})
    assert run(store, lambda r: pytest.fail('unverified CXS peer'))['checked'] == 0
    assert wd.run(store)['verified'] == 1
    calls = []

    def reply(request):
        calls.append(str(request.url))
        if style == 'locale' and len(calls) == 1:
            return httpx.Response(303, headers={'Location': '/us/en'})
        return httpx.Response(200, text=hosted_page(detail=detail))

    assert run(store, reply)['merged'] == 1
    assert calls == ([board, direct] if style == 'locale' else [direct])
    for _ in range(2):
        add(store, [board, OFFICIAL_APPLY, detail])
        assert run(store, lambda r: pytest.fail('unexpected fetch'))['checked'] == 0
        assert Board(store).list(status='unsubmitted')['total'] == 0
        for u in (board, direct, detail, OFFICIAL_APPLY):
            resolved = sync.resolve({'url': u, 'website_job_id': old})
            assert resolved['job_id'] == prior['job_id']
            assert resolved['application']['confirmed'] and not resolved['queue']['allowed']
        assert len(ApplicationRecords(store).list()['applications']) == 1


@pytest.mark.parametrize('fields', [
    dict(ats='OTHER'), dict(siteType='internal'), dict(jobId='Q426SWEI3'),
    dict(reqId='Q426SWEI3'), dict(jobRequisitionId='Q426SWEI3'), dict(identifier='X'),
    dict(detail=PUBLIC_BOARD.replace('.com/', '.com.example/')),
    dict(detail=PUBLIC_BOARD + '?role=other'), dict(detail=PUBLIC_BOARD + '0'),
    dict(applyUrl=wd.url(tenant='other', req='Q426SWEI2-2') + '/apply'),
    dict(applyUrl=OFFICIAL_APPLY + '/redirect'), dict(applyUrl=OFFICIAL_APPLY + '?redirect=/'),
    dict(applyUrl=OFFICIAL_APPLY.replace('https://', 'http://'))])
def test_conflicting_board_and_ats_proofs_keep_both_postings(tmp_path, public_employer, fields):
    store = Store(tmp_path / 'jobs.db')
    add(store, [PUBLIC_BOARD, OFFICIAL_APPLY])
    wd.run(store)
    report = run(store, lambda r: httpx.Response(200, text=hosted_page(**fields)))
    assert report['checked'] == report['unavailable'] == 1
    assert Board(store).list(status='not_started')['total'] == 2


@pytest.mark.parametrize('location', ['https://other.test/us/en', '/us/fr', '/us/en?redirect=/',
                                       '/us/en/job/Q426SWEI2', '/us/en/..', '/us/en#token'])
def test_region_redirect_cannot_change_origin_or_request_other_routes(tmp_path, public_employer, location):
    store = Store(tmp_path / 'jobs.db')
    board = PUBLIC_BOARD.replace('/us/', '/global/')
    add(store, [board, OFFICIAL_APPLY])
    wd.run(store)
    def reply(r):
        assert str(r.url) == board
        return httpx.Response(303, headers={'Location': location})
    assert run(store, reply)['unavailable'] == 1
    with store.connect() as c:
        assert posting_key(board, c) == job_key(board)


def test_only_the_cxs_verified_application_route_can_vouch_for_a_board(tmp_path, public_employer):
    store = Store(tmp_path / 'jobs.db')
    add(store, [PUBLIC_BOARD, wd.url()])
    wd.run(store)
    assert run(store, lambda r: httpx.Response(200, text=hosted_page()))['conflicts'] == 1
    with store.connect() as c:
        assert posting_key(PUBLIC_BOARD, c) == job_key(PUBLIC_BOARD)
        assert posting_key(OFFICIAL_APPLY, c) == job_key(OFFICIAL_APPLY)
    assert Board(store).list(status='not_started')['total'] == 2


def test_board_requests_are_bounded_by_route_tenant_and_prior_ats_evidence(tmp_path, public_employer):
    store = Store(tmp_path / 'jobs.db')
    add(store, [OFFICIAL_APPLY, PUBLIC_BOARD + '0', PUBLIC_BOARD + '?unknown=1',
                PUBLIC_BOARD.replace('.com/', '.com.example/'), PUBLIC_BOARD.replace('employer', 'other'),
                PUBLIC_BOARD + '#other', PUBLIC_BOARD.replace('https://', 'https://www.')])
    wd.run(store)
    assert run(store, lambda r: pytest.fail('unrelated board requested'))['checked'] == 0


@pytest.mark.parametrize('limit', [1, 2])
def test_old_unverified_board_peer_has_priority_and_uses_remaining_budget(tmp_path, public_employer, limit, monkeypatch):
    monkeypatch.setattr('jobs_radar.job_details.WORKDAY_PACE', 0.0)
    store = Store(tmp_path / 'jobs.db')
    other = wd.url(tenant='aa')
    add(store, [PUBLIC_BOARD, OFFICIAL_APPLY])
    wd.run(store, lambda r: httpx.Response(503))
    with store.connect(True) as c:
        c.execute('UPDATE workday_posting_checks SET checked_at=0')
    add(store, [PUBLIC_BOARD, OFFICIAL_APPLY, other, APPLE])
    calls = []
    async def run_collection():
        # Hold CXS until the regular public provider has used a slot.
        initial = asyncio.Event()
        async def handle(r):
            url = str(r.url)
            calls.append(url)
            if url == PUBLIC_BOARD:
                return httpx.Response(200, text=hosted_page())
            if 'jobs.apple.com' in url:
                initial.set()
                return httpx.Response(200, text=apple())
            async with asyncio.timeout(2):
                await initial.wait()
            return httpx.Response(200, json=wd.response())
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            return await identity.refresh_postings(store, client, limit=limit)
    result = asyncio.run(run_collection())
    assert result['public']['checked'] == result['workday']['checked'] == limit
    assert next(u for u in calls if '/wday/cxs/' in u) == wd.endpoint(OFFICIAL_APPLY)['cxs_url']
    assert calls.count(PUBLIC_BOARD) == result['public']['merged'] == limit - 1
    if limit == 1:
        assert run(store, lambda r: httpx.Response(200, text=hosted_page()))['merged'] == 1
    with store.connect() as c:
        assert posting_key(PUBLIC_BOARD, c) == posting_key(OFFICIAL_APPLY, c)
        assert posting_key(PUBLIC_BOARD, c) != posting_key(other, c)


def test_priority_discovers_a_pair_before_unrelated_new_posts_without_assuming_a_merge(tmp_path):
    store = Store(tmp_path / 'jobs.db')
    add(store, [wd.url(tenant='aaa'), wd.url(), OFFICIAL_APPLY])
    calls = []
    def handle(request):
        calls.append(request.url.host)
        return httpx.Response(200, json=wd.response(req='ID' + str(len(calls))))
    report = wd.run(store, handle, limit=2)
    assert calls == ['employer.wd1.myworkdayjobs.com'] * 2
    assert report['verified'] == 2 and report['merged'] == 0
    assert Board(store).list(status='not_started')['total'] == 3
