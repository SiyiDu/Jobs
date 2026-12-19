"""General first-party identity reconciliation; no company allowlist."""
import asyncio
import json
import uuid
from unittest.mock import patch

import httpx
import pytest

from jobs_radar.application_records import ApplicationRecords
from jobs_radar.application_progress import ApplicationProgress
from jobs_radar.extension_sync import ExtensionSync, EXTENSION_ID
from jobs_radar.job_match import posting_key, job_key
from jobs_radar.store import Store
from jobs_radar.workday_identity import endpoint, refresh
from test_application_model_v2 import receipt, record
from test_store import observation


def url(tenant='employer', site='external', req='Q426SWEI2'):
    return f'https://{tenant}.wd1.myworkdayjobs.com/en-US/{site}/job/California/Engineer_{req}'


def shared_url(tenant='employer', req='Q426SWEI2', shard='wd1'):
    return f'https://{shard}.myworkdaysite.com/recruiting/{tenant}/External/job/California/Engineer_{req}'


def add(store, urls):
    store.ingest('simplify:newgrad', [{**observation(url=u), 'source_id': str(i)} for i, u in enumerate(urls)], 'synthetic')


def response(req='Q426SWEI2', **extra):
    return {'jobPostingInfo': dict(id='00000000000000000000000000000001', jobReqId=req,
                                    title='Software Engineer', **extra)}


def run(store, handler=None, **kwargs):
    async def skip_wait(seconds):
        pass
    kwargs.setdefault('sleep', skip_wait)
    async def execute():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler or (lambda r: httpx.Response(200, json=response())))) as client:
            return await refresh(store, client, **kwargs)
    return asyncio.run(execute())


@pytest.mark.parametrize('receipt_first', [True, False])
def test_requisition_case_survives_reingest_restart_and_receipt_replay(tmp_path, receipt_first):
    db = tmp_path / 'jobs.sqlite'
    store = Store(db)
    listed, applied = url(req='jr1234'), url(req='JR1234') + '/apply/applyManually'
    others = [url(req='JR1234-1'), url(tenant='other', req='JR1234')]
    sync, device = ExtensionSync(store), str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    event = {**receipt('ats_confirmation'), 'job_url': applied}
    # Reproduce the two independent rows written by the previous version.
    with patch('jobs_radar.posting_keys.requisition_key', lambda parts: json.dumps(parts, separators=(',', ':'))):
        if receipt_first:
            original = sync.receive(device, event)
        add(store, [listed, *others])
        if not receipt_first:
            original = sync.receive(device, event)
        jid = sync.resolve({'url': listed})['job_id']
        assert not sync.resolve({'url': listed})['application']['submitted']
        assert sync.resolve({'url': applied})['state'] == 'unmatched'
    with store.connect(True) as c:
        c.execute("DELETE FROM schema_migrations WHERE name='workday-requisition-case-v1'")

    store = Store(db)
    for cycle in range(2):
        sync = ExtensionSync(store)
        assert store.get_jobs([jid])[0]['status'] == 'submitted'
        assert len(store.search(statuses=['not_started'])['jobs']) == len(others)
        for page in (listed, applied, url(req='Jr1234')):
            found = sync.resolve({'url': page})
            assert found['job_id'] == jid
            assert found['application']['id'] == original['application_id'] and found['application']['confirmed']
            assert not found['queue']['allowed'] and found['queue']['reason'] == 'application_history'
        assert all(sync.resolve({'url': page})['queue']['allowed'] for page in others)
        sync.receive(device, event)
        assert len(ApplicationRecords(store).list()['applications']) == 1
        if cycle == 0:
            add(store, [listed, *others, applied])
            store = Store(db)


def test_case_migration_reuses_verified_cxs_identity(tmp_path):
    db = tmp_path / 'jobs.sqlite'
    store = Store(db)
    page = url(req='aBc12-2')
    with patch('jobs_radar.posting_keys.requisition_key', lambda parts: json.dumps(parts, separators=(',', ':'))):
        add(store, [page])
        assert run(store)['verified'] == 1
        with store.connect(True) as c:
            official = posting_key(page, c)
            c.execute("DELETE FROM schema_migrations WHERE name='workday-requisition-case-v1'")
    with Store(db).connect() as c:
        assert posting_key(url(req='ABC12-2'), c) == official
        assert posting_key(url(req='ABC12-3'), c) != official


@pytest.mark.parametrize('tenant,req', [('snapchat', 'Q426SWEI2'), ('anothercompany', 'JR-00123'), ('thirdcompany', 'ENG2027')])
def test_general_merge_retains_sources_history_receipts_and_old_links(tmp_path, tenant, req):
    store = Store(tmp_path / 'jobs.sqlite')
    a, b = url(tenant, 'sourced', req), url(tenant, 'careers', req + '-2')
    add(store, [a, b])
    sync, device = ExtensionSync(store), str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    event = {**receipt('ats_confirmation'), 'job_url': a}
    previous = sync.receive(device, event)
    with store.connect(True) as c:
        c.execute('UPDATE owner_submission_undo SET expires=0')
        apps = [dict(r) for r in c.execute('SELECT * FROM applications ORDER BY job_id')]
        events = [dict(r) for r in c.execute('SELECT * FROM application_events ORDER BY event_key')]
    result = run(store, lambda r: httpx.Response(200, json=response(req)))
    assert result['merged'] == 1 and result['verified'] == 2
    with store.connect() as c:
        journal = json.loads(c.execute("SELECT payload FROM audit WHERE event='source_alias_consolidation'").fetchone()[0])
        assert journal['before']['job_aliases'] == []
        assert len({r['job_id'] for r in journal['before']['observations']}) == 2
        assert len({r['job_id'] for r in journal['before']['search_index']}) == 2
        assert set(journal['before']) == {'observations', 'search_index', 'job_screening', 'job_aliases', 'first_seen'}
    jobs = store.search()['jobs']
    assert len(jobs) == 1 and jobs[0]['status'] == 'submitted'
    assert len(store.get_jobs([jobs[0]['id']])[0]['all_sources']) == 2
    assert sync.receive(device, event) == previous
    assert len(ApplicationRecords(store).list()['applications']) == 1
    for page in (a, b, b + '/apply/applyManually'):
        resolved = sync.resolve({'url': page})
        assert resolved['job_id'] == jobs[0]['id'] and not resolved['queue']['allowed']
        assert {job_key(a), job_key(b)} <= set(resolved['identity_job_keys'])
    with store.connect() as c:
        assert [dict(r) for r in c.execute('SELECT * FROM applications ORDER BY job_id')] == apps
        assert [dict(r) for r in c.execute('SELECT * FROM application_events ORDER BY event_key')] == events
    add(store, [b, a])
    assert len(store.search()['jobs']) == 1


def test_unverified_and_different_requisitions_and_tenants_remain_separate(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    urls = [url(), url(req='Q426SWEI2-2'), url(req='Q326SWEI2'), url(tenant='other')]
    add(store, urls)
    def handler(r):
        if str(r.url).endswith('-2'):
            return httpx.Response(404)
        return httpx.Response(200, json=response('Q326SWEI2' if str(r.url).endswith('Q326SWEI2') else 'Q426SWEI2'))
    result = run(store, handler)
    assert result['unavailable'] == 1 and result['merged'] == 0
    assert len(store.search()['jobs']) == 4
    with store.connect() as c:
        assert len({posting_key(u, c) for u in urls}) == 4


def test_bound_attempt_can_be_confirmed_using_a_verified_workday_alias(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    original, alias = url(), shared_url(req='Q426SWEI2-3')
    add(store, [original, alias])
    sync, device = ExtensionSync(store), str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    attempt = sync.receive(device, {**receipt(), 'job_url': original})
    assert run(store)['merged'] == 1
    records = ApplicationRecords(store)
    old, = records.list()['applications']
    job, = store.get_jobs([attempt['job_id']])
    change = dict(action='confirm', application_id=old['id'], expected_version=old['version'],
        value=dict(job_id=job['id'], expected_job_version=job['version'], source_url=alias,
                   observed_at=receipt()['observed_at'], reference='Official Candidate Home receipt'))
    records.mutate([change], 'verified-workday-alias')
    updated, = records.list()['applications']
    assert updated['id'] == old['id'] == attempt['application_id']
    assert updated['submission']['confirmed']
    assert updated['submission']['attempted_at'] == old['submission']['attempted_at']
    assert sync.resolve({'url': alias})['application']['confirmed']


@pytest.mark.parametrize('attempt_url', [url(), shared_url(req='Q426SWEI2-3')])
def test_verified_cross_host_posting_shares_an_attempt_but_other_scopes_do_not(tmp_path, attempt_url):
    store = Store(tmp_path / 'jobs.sqlite')
    modern, shared = url(), shared_url(req='Q426SWEI2-3')
    other_tenant = shared_url(tenant='different', req='Q426SWEI2-3')
    other_shard = shared_url(req='Q426SWEI2-3', shard='wd2')
    sibling, unavailable = shared_url(req='Q426SWEI2-4'), shared_url(req='Q426SWEI2-5')
    add(store, [modern, shared, other_tenant, other_shard, sibling, unavailable])
    sync, device = ExtensionSync(store), str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    attempt = {**receipt('submit_attempt'), 'job_url': attempt_url}
    original = sync.receive(device, attempt)

    def handler(request):
        path = request.url.path
        if path.endswith('-5'):
            return httpx.Response(404)
        return httpx.Response(200, json=response('Q426SWEI2-4' if path.endswith('-4') else 'Q426SWEI2'))

    assert run(store, handler)['merged'] == 1
    assert sync.receive(device, attempt) == original
    assert len(ApplicationRecords(store).list()['applications']) == 1
    assert len(store.search(statuses=['not_started'])['jobs']) == 4
    legacy_key = '["wd1.myworkdaysite.com","workday","Q426SWEI2-3"]'
    for page in (modern, shared, shared + '/apply/applyManually'):
        found = sync.resolve({'url': page})
        assert found['job_id'] == original['job_id']
        assert found['application']['id'] == original['application_id']
        assert found['application']['submitted'] and not found['application']['confirmed']
        assert found['queue']['reason'] == 'application_history'
        assert {job_key(modern), job_key(shared)} <= set(found['identity_job_keys'])
        assert (legacy_key in found['identity_job_keys']) == (page != modern)
    for page in (other_tenant, other_shard, sibling, unavailable):
        found = sync.resolve({'url': page, 'website_job_id': original['job_id']})
        assert found['job_id'] != original['job_id']
        assert found['queue']['allowed'] and not found['application']['submitted']
        assert job_key(shared) not in found['identity_job_keys']


def test_existing_shared_source_and_receipt_are_rekeyed_from_saved_urls(tmp_path):
    database = tmp_path / 'jobs.sqlite'
    store = Store(database)
    modern, shared = url(), shared_url(req='Q426SWEI2-3')
    add(store, [modern, shared])
    sync, device = ExtensionSync(store), str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    attempt = {**receipt('submit_attempt'), 'job_url': shared}
    original = sync.receive(device, attempt)
    jid = original['job_id']
    # Simulate a database written before the shared-host keys carried tenants.
    legacy_key = '["wd1.myworkdaysite.com","workday","Q426SWEI2-3"]'
    with store.connect(True) as c:
        c.execute("DELETE FROM schema_migrations WHERE name='workday-shared-tenant-keys-v1'")
        c.execute('UPDATE jobs SET job_key=? WHERE id=?', (legacy_key, jid))
        c.execute('UPDATE applications SET job_key=? WHERE job_id=?', (legacy_key, jid))
    reopened = Store(database)
    assert reopened.get_jobs([jid])[0]['job_key'] == job_key(shared)
    assert run(reopened)['merged'] == 1
    resumed_sync = ExtensionSync(reopened)
    assert resumed_sync.receive(device, attempt) == original
    assert resumed_sync.resolve({'url': modern})['application']['id'] == original['application_id']
    assert reopened.search(statuses=['not_started'])['jobs'] == []


def test_migration_leaves_a_legacy_key_shared_by_multiple_tenants_unbound(tmp_path):
    database = tmp_path / 'jobs.sqlite'
    store = Store(database)
    a, b = shared_url(), shared_url(tenant='other')
    add(store, [a, b])
    legacy_key = '["wd1.myworkdaysite.com","workday","Q426SWEI2"]'
    with store.connect(True) as c:
        c.execute("DELETE FROM schema_migrations WHERE name='workday-shared-tenant-keys-v1'")
        jid = c.execute("SELECT job_id FROM observations WHERE source_id='0'").fetchone()[0]
        other_id = c.execute("SELECT job_id FROM observations WHERE source_id='1'").fetchone()[0]
        c.execute('UPDATE observations SET job_id=?', (jid,))
        c.execute('UPDATE search_index SET job_id=?', (jid,))
        c.execute('DELETE FROM applications WHERE job_id=?', (other_id,))
        c.execute('DELETE FROM jobs WHERE id=?', (other_id,))
        c.execute('UPDATE jobs SET job_key=? WHERE id=?', (legacy_key, jid))
        c.execute('UPDATE applications SET job_key=? WHERE job_id=?', (legacy_key, jid))
    reopened = Store(database)
    assert reopened.get_jobs([jid])[0]['job_key'] == legacy_key
    add(reopened, [a, b])
    assert run(reopened)['merged'] == 0
    sync = ExtensionSync(reopened)
    assert sync.resolve({'url': a})['job_id'] != sync.resolve({'url': b})['job_id']


def test_feed_metadata_cannot_register_identity(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, [url(), url(req='Q426SWEI2-2')])
    store.ingest('speedyapply:SWE:newgrad', [{**observation('speedyapply', url=url(req='Q426SWEI2-3')),
                 'jobReqId': 'Q426SWEI2', 'raw': response()}], 'forged')
    assert len(store.search()['jobs']) == 3
    assert run(store, lambda r: httpx.Response(403))['merged'] == 0


def test_independent_applications_keep_their_ids_and_share_one_discovery_job(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    a, b = url(), url(req='Q426SWEI2-2')
    add(store, [a, b])
    records = ApplicationRecords(store)
    for i, u in enumerate([a, b]):
        records.mutate([dict(action='create', value=record(u))], 'owner-record-' + str(i))
    progress = ApplicationProgress(store)
    for i,row in enumerate(records.list()['applications']):
        progress.update(row['id'], 'interview' if i == 0 else 'rejected', row['progress']['version'],
                        f'independent-progress-{i}', 'Synthetic independent application progress')
    with store.connect(True) as c:
        c.execute("UPDATE applications SET status='submitted',confirmed_at=1 WHERE job_key=?", (job_key(a),))
    before = {r['id']:r for r in records.list()['applications']}
    with store.connect() as c:
        apps = [dict(r) for r in c.execute('SELECT * FROM applications ORDER BY job_id')]
        events = [dict(r) for r in c.execute('SELECT * FROM application_events ORDER BY event_key')]
    result = run(store)
    assert result['held'] == 0 and result['merged'] == 1
    after = {r['id']:r for r in records.list()['applications']}
    assert set(after)==set(before) and len(after)==2
    assert len(store.search()['jobs']) == 1
    canonical = store.search()['jobs'][0]['id']
    assert all(r['job']['id']==canonical for r in after.values())
    assert {r['job_id'] for r in after.values()}=={r['job_id'] for r in before.values()}
    for aid,row in after.items():
        assert row['submission'] == before[aid]['submission']
        assert row['progress'] == before[aid]['progress']
        assert row['kind'] == before[aid]['kind'] == 'newgrad'
    with store.connect() as c:
        assert [dict(r) for r in c.execute('SELECT * FROM applications ORDER BY job_id')] == apps
        assert [dict(r) for r in c.execute('SELECT * FROM application_events ORDER BY event_key')] == events
    for u in (a,b):
        resolved=ExtensionSync(store).resolve({'url':u})
        assert resolved['job_id']==canonical and not resolved['queue']['allowed']
    with store.connect() as c:
        from jobs_radar.application_records import receipt_application
        with pytest.raises(ValueError, match='Multiple applications'):
            receipt_application(c,canonical,posting_key(a,c))
    # Editing either record remains independent, including the archived job ID.
    for i,row in enumerate(after.values()):
        records.mutate([dict(action='update',application_id=row['id'],expected_version=row['version'],
                             value={**row,'jobTitle':f'Independent edit {i}'})],f'edit-independent-{i}')
    assert {r['jobTitle'] for r in records.list()['applications']}=={'Independent edit 0','Independent edit 1'}
    add(store,[b,a])
    assert len(store.search()['jobs'])==1 and len(records.list()['applications'])==2
    # Hiding the representative's application does not detach the other record.
    current = records.list()['applications']
    representative = next(row for row in current if row['job_id'] == canonical)
    survivor = next(row for row in current if row['job_id'] != canonical)
    records.mutate([dict(action='delete', application_id=representative['id'],
                         expected_version=representative['version'])], 'hide-representative-record')
    remaining = records.list()['applications']
    assert len(remaining)==1 and remaining[0]['id']==survivor['id']
    assert remaining[0]['job']['id']==canonical and remaining[0]['kind']=='newgrad'
    progress.update(survivor['id'],'interview',survivor['progress']['version'],
                    'edit-surviving-progress','Synthetic owner correction',action='correct',interview_round=2)
    assert records.list()['applications'][0]['progress']['round']==2
    with store.connect() as c:
        from jobs_radar.application_kind import resolve
        assert resolve(c,survivor['job_id'],{'jobTitle':'Engineer'})=='newgrad'


def test_cache_backfill_new_entry_and_unavailable_retry(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    a, b = url(), url(req='Q426SWEI2-2')
    add(store, [a])
    assert run(store)['checked'] == 1
    assert run(store)['checked'] == 0
    add(store, [a, b])
    assert run(store)['merged'] == 1
    assert run(store)['checked'] == 0
    with store.connect(True) as c:
        c.execute('UPDATE workday_posting_checks SET checked_at=0')
    assert run(store, lambda r: httpx.Response(500))['unavailable'] == 2
    assert len(store.search()['jobs']) == 1
    assert run(store)['checked'] == 0


def test_changed_official_identity_does_not_reassign_existing_history(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, [url(), url(req='Q426SWEI2-2')])
    run(store)
    with store.connect(True) as c:
        before = posting_key(url(), c)
        c.execute('UPDATE workday_posting_checks SET checked_at=0')
    result = run(store, lambda r: httpx.Response(200, json=response('DIFFERENT')))
    assert result['conflicts'] == 2
    with store.connect() as c:
        assert posting_key(url(), c) == before


@pytest.mark.parametrize('bad', [url().replace('https:', 'http:'), url().replace('.com/', '.com.evil.test/'),
    url().replace('https://', 'https://user:secret@'), url().replace('.com/', '.com:444/'),
    url().replace('/California/', '/%2e%2e/'), url().replace('Engineer_', '%2fEngineer_'),
    'https://127.0.0.1/job/CA/Engineer_123', shared_url().replace('/recruiting/employer/', '/recruiting/%2e%2e/'),
    shared_url().replace('myworkdaysite.com/', 'myworkdaysite.com.evil.test/'),
    shared_url().replace('/recruiting/employer/External/', '/External/')])
def test_unsupported_or_unsafe_targets_never_fetched(bad):
    assert endpoint(bad) is None


def test_shared_endpoint_retains_site_case_and_canonical_tenant_host():
    target = endpoint(shared_url().replace('/recruiting/', '/en-US/recruiting/') + '/apply?source=feed')
    assert target['url'] == shared_url()
    assert target['cxs_url'] == 'https://wd1.myworkdaysite.com/wday/cxs/employer/External/job/California/Engineer_Q426SWEI2'
    assert target['tenant_host'] == 'employer.wd1.myworkdayjobs.com'
    assert json.loads(target['raw_key']) == ['wd1.myworkdaysite.com', 'workday', 'employer', 'Q426SWEI2']


@pytest.mark.parametrize('status,body', [(302, response()), (200, {'jobPostingInfo': {}}),
    (200, {'jobPostingInfo': {'jobReqId': 'same', 'id': {}, 'title': 'Engineer'}}),
    (200, {'oops': 'unrelated'}), (200, {'oversized': 'x' * (1024 * 1024)})])
def test_unusable_official_responses_do_not_merge(tmp_path, status, body):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, [url(), url(req='Q426SWEI2-2')])
    result = run(store, lambda r: httpx.Response(status, json=body, headers={'Location': 'https://evil.test'}))
    assert result['unavailable'] == 2 and result['merged'] == 0


def test_bounded_incremental_backfill(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, [url(req='Q426SWEI2-' + str(i)) for i in range(3)])
    first = run(store, limit=1)
    assert first['checked'] == 1 and first['remaining'] == 2
    second = run(store, limit=2)
    assert second['checked'] == 2 and second['remaining'] == 0
    assert len(store.search()['jobs']) == 1


def test_new_urls_are_not_starved_by_old_failures(tmp_path):
    store = Store(tmp_path/'jobs.sqlite'); add(store, [url()])
    assert run(store, lambda r: httpx.Response(500))['unavailable'] == 1
    with store.connect(True) as c: c.execute('UPDATE workday_posting_checks SET checked_at=0')
    newer = url(req='Q426SWEI2-2')
    add(store, [url(), newer])
    fetched = []
    def handler(r): fetched.append(str(r.url)); return httpx.Response(200, json=response())
    assert run(store, handler, limit=1)['verified'] == 1
    assert fetched == [endpoint(newer)['cxs_url']]


def test_collection_automatically_verifies_new_company_and_collapses_listing(tmp_path, monkeypatch):
    from jobs_radar import sources
    store = Store(tmp_path / 'jobs.sqlite')
    a, b = url('not-in-any-allowlist'), url('not-in-any-allowlist', 'another', 'Q426SWEI2-7')
    async def feed(client, stream, store=None):
        return [{**observation(url=u), 'source_id': str(i)} for i, u in enumerate([a, b])]
    monkeypatch.setattr(sources, 'fetch_stream', feed)
    monkeypatch.setattr(sources, 'ACTIVE_STREAMS', sources.ACTIVE_STREAMS[:1])
    client = httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200, json=response())))
    monkeypatch.setattr(sources.httpx, 'AsyncClient', lambda **kwargs: client)
    assert asyncio.run(sources.collect(store))[0]['ok']
    assert len(store.search()['jobs']) == 1


def test_untouched_variant_joins_submitted_posting_during_its_undo_window(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, [url(), url(req='Q426SWEI2-2')])
    sync, device = ExtensionSync(store), str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    sync.receive(device, {**receipt('ats_confirmation'), 'job_url': url()})
    # The submitted posting is not listed again as new while undo is open.
    assert run(store)['merged'] == 1
    assert store.search(statuses=['not_started'])['jobs'] == []


def test_external_application_is_resolved_through_fetched_alias(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    a, b = url(), url(req='Q426SWEI2-2')
    records = ApplicationRecords(store)
    records.mutate([dict(action='create', value=record(b))], 'external-record')
    add(store, [a, b])
    original = records.list()['applications'][0]['id']
    run(store)
    add(store, [a, b])
    sync = ExtensionSync(store)
    for page in (a, b):
        assert sync.resolve({'url': page})['application']['id'] == original
        assert not sync.resolve({'url': page})['queue']['allowed']
    assert len(records.list()['applications']) == 1


def test_owner_change_keeps_older_alias_ids_resolvable(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    a, b, d = url(), url(req='Q426SWEI2-2'), url(req='Q426SWEI2-3')
    add(store, [a, b])
    old_ids = [r['id'] for r in store.search()['jobs']]
    run(store)
    add(store, [a, b, d])
    sync, device = ExtensionSync(store), str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    sync.receive(device, {**receipt('ats_confirmation'), 'job_url': d})
    with store.connect(True) as c:
        c.execute('UPDATE owner_submission_undo SET expires=0')
    assert run(store)['merged'] == 1
    assert len(store.get_jobs(old_ids)) == 1
    assert store.get_jobs(old_ids)[0]['status'] == 'submitted'


def test_workday_keys_ignore_display_variants_and_distinguish_every_tenant_and_requisition():
    from itertools import product
    for builder in (url, shared_url):
        keys = {}
        for tenant, number, suffix in product(('alpha','beta','a-b'), ('1234','5678'), ('','-1','-2')):
            req = 'JR' + number + suffix
            expected = job_key(builder(tenant=tenant,req=req))
            assert expected and json.loads(expected)[1] == 'workday'
            assert expected not in keys, (keys.get(expected), tenant, req)
            keys[expected] = (tenant,req)
            for case, tail in product((req.upper(),req.lower(),req.capitalize()), ('','/apply','/apply/applyManually')):
                page = builder(tenant=tenant,req=case).replace('/California/Engineer_', '/Other/Updated-Title_')
                assert job_key(page + tail + '?utm_source=fixture') == expected


def test_coordinated_cxs_pace_stops_without_spending_rate_limited_checks(tmp_path):
    from jobs_radar.job_details import MAX_LIMITED, WORKDAY_PACE
    store = Store(tmp_path / 'jobs.sqlite')
    urls = [url(tenant='org' + str(i)) for i in range(MAX_LIMITED + 4)]
    add(store, urls)
    calls, pauses = [], []

    async def pause(seconds):
        pauses.append(seconds)
        # The collector is not holding a write transaction during backoff.
        with store.connect(True) as c:
            assert c.in_transaction

    def handler(request):
        calls.append(request.url.host)
        if len(calls) == 1:
            return httpx.Response(200, json=response())
        return httpx.Response(429, headers={'Retry-After': '39'})

    summary = run(store, handler, sleep=pause)
    assert len(set(calls)) == summary['checked'] == MAX_LIMITED + 1
    assert pauses == [WORKDAY_PACE] + [39] * (MAX_LIMITED - 1)
    assert summary['limited'] == MAX_LIMITED and summary['unavailable'] == 0
    assert summary['remaining'] == len(urls) - 1
    assert run(store)['checked'] == len(urls) - 1


def test_cxs_time_budget_keeps_remainder_eligible(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, [url(), url(req='Q426SWEI2-2'), url(req='Q426SWEI2-3')])
    first = run(store, budget=1)
    assert first['checked'] == 1 and first['remaining'] == 2
    second = run(store, lambda r: httpx.Response(429, headers={'Retry-After': '1800'}), budget=120)
    assert second['limited'] == 1 and second['remaining'] == 2
    assert run(store)['checked'] == 2


def test_limited_batch_retains_the_slower_cadence_after_a_success(tmp_path):
    from jobs_radar.job_details import LIMITED_WAIT
    store = Store(tmp_path / 'jobs.sqlite')
    urls = [url(tenant=f'org{i}') for i in range(3)]
    add(store, urls)
    pauses = []
    async def pause(seconds):
        pauses.append(seconds)
    replies = iter([httpx.Response(429), httpx.Response(200, json=response()),
                    httpx.Response(200, json=response())])
    summary = run(store, lambda request: next(replies), sleep=pause, urls=urls)
    assert pauses == [LIMITED_WAIT, LIMITED_WAIT]
    assert summary['verified'] == 2 and summary['limited'] == summary['remaining'] == 1
