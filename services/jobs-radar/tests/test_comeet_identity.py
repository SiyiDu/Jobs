import json
import uuid

import pytest

from jobs_radar.application_records import ApplicationRecords
from jobs_radar.extension_sync import ExtensionSync, EXTENSION_ID
from jobs_radar.job_match import job_key
from jobs_radar.profiles import ProfileConflict
from jobs_radar.store import Store
from test_store import observation

FORM = 'https://www.comeet.co/jobs/01.ABC/12.DEF/apply'
PUBLIC = 'https://www.comeet.com/jobs/example/01.ABC/software-engineer/12.DEF'
SOURCE = 'https://example.com/open-position?software-engineer&uid=99.AAA&uid=12.DEF&uid=99.AAA'
DATE = '2026-10-30T20:00:00Z'


def setup(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    store.ingest('simplify:newgrad', [observation(url=SOURCE)], 'test')
    sync = ExtensionSync(store)
    device = str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    return store, sync, device, store.search()['jobs'][0]['id']


def receipt(**extra):
    return dict(event_id=str(uuid.uuid4()), job_url=PUBLIC, job_title='Software Engineer',
                company='Example', observed_at=DATE, proof='ats_confirmation') | extra


def test_frame_and_public_posting_share_tenant_scoped_identity():
    assert job_key(FORM) == job_key(PUBLIC)
    assert job_key(FORM) == job_key(FORM.replace('/apply', '/social'))
    for other in (FORM.replace('12.DEF', '12.DEA'), FORM.replace('01.ABC', '02.ABC'),
                  FORM.replace('comeet.co', 'evilcomeet.co'), FORM.replace('/apply', '/unrelated')):
        assert job_key(FORM) != job_key(other)
    assert job_key(SOURCE) != job_key(FORM)


def test_observed_embedding_links_receipt_and_guards_future_applications(tmp_path):
    store, sync, device, jid = setup(tmp_path)
    sibling = SOURCE.replace('12.DEF', '33.AAA')
    store.ingest('speedyapply:SWE:newgrad', [observation('speedyapply', url=sibling)], 'sibling')
    assert sync.resolve({'url':FORM, 'website_job_id':jid})['state'] == 'unmatched'
    linked = sync.resolve({'url':FORM, 'embedded_source_url':SOURCE})
    assert linked['job_id'] == jid
    event = receipt(embedded_source_url=SOURCE)
    result = sync.receive(device, event)
    assert result['job_id'] == jid and result['job_ids'] == [jid]
    assert sync.receive(device, event) == result
    assert store.get_jobs([jid])[0]['status'] == 'submitted'
    assert sync.resolve({'url':SOURCE})['application']['confirmed']
    assert not sync.resolve({'url':FORM})['queue']['allowed']
    assert not sync.resolve({'url':sibling})['application']['confirmed']
    assert len(ApplicationRecords(store).list()['applications']) == 1


def test_unknown_embedding_does_not_drop_the_receipt(tmp_path):
    store, sync, device, jid = setup(tmp_path)
    result = sync.receive(device, receipt(embedded_source_url=SOURCE.replace('example.com', 'other.example.com')))
    assert result['state'] == 'submitted' and result['job_ids'] == []
    assert store.get_jobs([jid])[0]['status'] == 'not_started'


def legacy_record(store, sync, device):
    result = sync.receive(device, receipt(proof='tracker_record'))
    legacy = json.dumps(['comeet.com','path','/jobs/example/01.ABC/software-engineer/12.DEF'], separators=(',',':'))
    with store.connect(True) as c:
        c.execute('UPDATE applications SET job_key=? WHERE application_id=?', (legacy, result['application_id']))
    return ApplicationRecords(store).list()['applications'][0]


def correction(app, jid, **overrides):
    return dict(action='confirm', application_id=app['id'], expected_version=app['version'],
                value=dict(job_id=jid, expected_job_version=0, source_url=SOURCE,
                           reference='Owner supplied official success in the sole embedded application frame',
                           observed_at=DATE) | overrides)


def test_owner_correction_preserves_legacy_id_date_and_replay(tmp_path):
    store, sync, device, jid = setup(tmp_path)
    old = legacy_record(store, sync, device)
    records = ApplicationRecords(store)
    change = correction(old, jid)
    result = records.mutate([change], 'verified-owner-correction')
    assert records.mutate([change], 'verified-owner-correction') == result
    new, = records.list()['applications']
    assert (new['id'], new['date']) == (old['id'], old['date'])
    assert new['job_id'] == jid and new['kind'] == 'newgrad'
    assert new['submission']['confirmed'] and new['version'] == old['version'] + 1
    assert store.get_jobs([jid])[0]['status'] == 'submitted'
    sync.receive(device, receipt())
    assert len(records.list()['applications']) == 1
    assert records.list()['applications'][0]['id'] == old['id']
    from jobs_radar.application_progress import ApplicationProgress
    item = ApplicationProgress(store).list(application_id=old['id'])['applications'][0]
    assert item['record_version'] == records.list()['applications'][0]['version']
    assert item['submission']['confirmed']


def test_legacy_unlinked_record_is_found_before_receiving_another_event(tmp_path):
    store, sync, device, jid = setup(tmp_path)
    old = legacy_record(store, sync, device)
    assert sync.resolve({'url':FORM})['application']['submitted']
    sync.receive(device, receipt())
    new, = ApplicationRecords(store).list()['applications']
    assert new['id'] == old['id'] and new['submission']['confirmed']
    assert store.get_jobs([jid])[0]['status'] == 'not_started'


def test_owner_correction_merges_unchanged_board_marker_without_duplicate_or_stale_undo(tmp_path):
    from jobs_radar.board import Board
    store, sync, device, jid = setup(tmp_path)
    old = legacy_record(store, sync, device)
    Board(store).mark_submitted(jid, 0, key='board-confirm')
    records = ApplicationRecords(store)
    manual = next(r for r in records.list()['applications'] if r['id'] != old['id'])
    change = correction(old, jid, expected_job_version=1)
    result = records.mutate([change], 'merge-board-confirm')
    assert records.mutate([change], 'merge-board-confirm') == result
    new, = records.list()['applications']
    assert (new['id'], new['date'], new['job_id']) == (old['id'], old['date'], jid)
    assert new['submission']['confirmed'] and new['version'] == old['version'] + 1
    job = store.get_jobs([jid])[0]
    assert job['version'] > 1
    assert {e['type'] for e in job['evidence']} >= {'owner_confirmation', 'official_success'}
    with store.connect() as c:
        assert c.execute('SELECT count(*) FROM application_events WHERE application_id=?', (manual['id'],)).fetchone()[0] == 0
        event = c.execute("SELECT payload FROM application_events WHERE kind='identity_merge'").fetchone()
        assert json.loads(event[0])['retired_application_id'] == manual['id']
    with pytest.raises(ValueError):
        Board(store).undo_submitted(jid, job['version'], 'stale-undo')
    sync.receive(device, receipt(embedded_source_url=SOURCE))
    assert len(records.list()['applications']) == 1


@pytest.mark.parametrize('change', ['metadata', 'progress', 'version'])
def test_owner_correction_never_overwrites_a_changed_manual_record(tmp_path, change):
    from jobs_radar.board import Board
    store, sync, device, jid = setup(tmp_path)
    old = legacy_record(store, sync, device)
    Board(store).mark_submitted(jid, 0, key='board-confirm')
    with store.connect(True) as c:
        if change == 'metadata':
            c.execute('UPDATE applications SET record_version=2 WHERE job_id=?', (jid,))
        elif change == 'progress':
            c.execute("UPDATE applications SET progress=json_set(progress,'$.stage','interview') WHERE job_id=?", (jid,))
        else:
            c.execute('UPDATE applications SET version=2 WHERE job_id=?', (jid,))
    records = ApplicationRecords(store)
    before = records.list()
    with pytest.raises(ValueError):
        records.mutate([correction(old, jid, expected_job_version=2 if change == 'version' else 1)], 'changed-manual')
    assert records.list() == before
    with store.connect() as c:
        assert c.execute('SELECT count(*) FROM official_posting_aliases').fetchone()[0] == 0


@pytest.mark.parametrize('override', [dict(expected_job_version=4), dict(source_url=SOURCE.replace('12.DEF','88.AAA')),
                                     dict(reference=''), dict(observed_at='invalid')])
def test_bad_correction_rolls_back_without_alias_or_record_changes(tmp_path, override):
    store, sync, device, jid = setup(tmp_path)
    old = legacy_record(store, sync, device)
    with pytest.raises((ValueError, ProfileConflict)):
        ApplicationRecords(store).mutate([correction(old,jid,**override)], 'bad-correction')
    assert ApplicationRecords(store).list()['applications'][0] == old
    with store.connect() as c:
        assert c.execute('SELECT count(*) FROM official_posting_aliases').fetchone()[0] == 0


def test_changed_embedding_cannot_reassign_a_registered_source(tmp_path):
    store, sync, device, jid = setup(tmp_path)
    sync.resolve({'url':FORM, 'embedded_source_url':SOURCE})
    with pytest.raises(ValueError, match='conflicts'):
        sync.resolve({'url':FORM.replace('12.DEF','99.AAA'), 'embedded_source_url':SOURCE})
    assert sync.resolve({'url':FORM})['job_id'] == jid


SINGLE_SOURCE = 'https://example.com/open-position?software-engineer&uid=12.DEF'


def test_known_source_variants_reuse_receipt_without_creating_another_application(tmp_path):
    from jobs_radar.board import Board
    store, sync, device, jid = setup(tmp_path)
    sync.receive(device, receipt(embedded_source_url=SOURCE))
    before = ApplicationRecords(store).list()['applications']
    seen = set()
    for page in ('', '&page=2', '&page=3'):
        url = SINGLE_SOURCE + page
        # A newly encountered variant is already blocked before collection.
        resolved = sync.resolve({'url':url})
        assert resolved['job_id'] == jid
        assert resolved['application']['confirmed'] and not resolved['queue']['allowed']
        assert job_key(url) in resolved['identity_job_keys']
        seen.add(job_key(url))
        assert seen <= set(resolved['identity_job_keys'])
        store.ingest('speedyapply:SWE:newgrad', [observation('speedyapply', url=url)], 'variant')
        assert store.search(statuses=['not_started'])['jobs'] == []
        assert Board(store).list()['total'] == 0
        assert len(store.get_jobs([jid])[0]['all_sources']) == 2
        after, = ApplicationRecords(store).list()['applications']
        assert {k: v for k, v in after.items() if k != 'job'} == {k: v for k, v in before[0].items() if k != 'job'}
    assert seen <= set(sync.resolve({'url':FORM})['identity_job_keys'])


def test_job_index_maps_stored_keys_without_reading_observation_payloads(tmp_path):
    from jobs_radar.comeet_identity import source_bindings, source_variants
    from jobs_radar.job_match import job_index
    store, sync, device, jid = setup(tmp_path)
    sync.receive(device, receipt(embedded_source_url=SOURCE))
    store.ingest('speedyapply:SWE:newgrad', [observation('speedyapply', url=SINGLE_SOURCE + '&page=2')], 'variant')
    with store.connect() as c:
        assert source_bindings(c)
        statements = []
        c.set_trace_callback(statements.append)
        index = job_index(c)
        c.set_trace_callback(None)
        assert not [s for s in statements if 'observations' in s]
        full = source_variants(c)
        expected = {}
        for row in c.execute("SELECT id,job_key FROM jobs WHERE job_key IS NOT NULL AND id NOT IN (SELECT alias_id FROM job_aliases)"):
            key = dict(c.execute('SELECT raw_key,canonical_key FROM official_posting_aliases')).get(row[1], full.get(row[1], row[1]))
            expected.setdefault(key, set()).add(row[0])
        assert index == expected


def test_upgrade_consolidates_untouched_variants_and_preserves_receipt_history(tmp_path):
    from jobs_radar.board import Board
    store, sync, device, jid = setup(tmp_path)
    store.ingest('speedyapply:SWE:newgrad', [observation('speedyapply', url=SINGLE_SOURCE + '&page=2')], 'variant')
    alias = next(j['id'] for j in store.search()['jobs'] if j['id'] != jid)
    # Legacy state: an external receipt was attached only to the exact source.
    sync.receive(device, receipt())
    sync.resolve({'url':FORM, 'embedded_source_url':SOURCE})
    assert store.get_jobs([alias])[0]['status'] == 'not_started'
    with store.connect(True) as c:
        before = {table: [dict(r) for r in c.execute(f'SELECT * FROM {table} ORDER BY 1')]
                  for table in ('applications', 'application_events')}
        c.execute("DELETE FROM schema_migrations WHERE name='comeet-verified-source-variants-v1'")
    upgraded = Store(store.path)
    assert upgraded.get_jobs([alias])[0]['id'] == jid
    assert Board(upgraded).list()['total'] == 0
    assert len(upgraded.search()['jobs']) == 1
    with upgraded.connect() as c:
        for table, rows in before.items():
            assert rows == [dict(r) for r in c.execute(f'SELECT * FROM {table} ORDER BY 1')]
        report = json.loads(c.execute("SELECT report FROM schema_migrations WHERE name='comeet-verified-source-variants-v1'").fetchone()[0])
        assert report['mergeable'] == 1 and report['held'] == 0
        assert c.execute("SELECT count(*) FROM audit WHERE event='source_alias_consolidation'").fetchone()[0] == 1
    Store(store.path)
    with upgraded.connect() as c:
        assert c.execute("SELECT count(*) FROM audit WHERE event='source_alias_consolidation'").fetchone()[0] == 1


@pytest.mark.parametrize('url', [
    SINGLE_SOURCE.replace('12.DEF', '99.AAA'),
    SINGLE_SOURCE + '&uid=99.AAA',
    SINGLE_SOURCE.replace('example.com', 'other.example.com'),
    SINGLE_SOURCE.replace('open-position', 'other-position'),
    SINGLE_SOURCE + '&tenant=another',
    SINGLE_SOURCE + '&page=application',
    SINGLE_SOURCE + '#another',
    SINGLE_SOURCE.replace('software-engineer', 'other-role'),
])
def test_source_variants_do_not_cross_unverified_identity_boundaries(tmp_path, url):
    store, sync, device, _ = setup(tmp_path)
    sync.receive(device, receipt(embedded_source_url=SOURCE))
    store.ingest('speedyapply:SWE:newgrad', [observation('speedyapply', url=url)], 'distinct')
    job, = store.search(statuses=['not_started'])['jobs']
    resolved = sync.resolve({'url':url})
    assert resolved['job_id'] == job['id']
    assert not resolved['application']['submitted']


def test_same_uid_with_two_verified_tenants_does_not_infer_a_variant(tmp_path):
    store, sync, _, _ = setup(tmp_path)
    other = SOURCE + '&other-role'
    store.ingest('speedyapply:SWE:newgrad', [observation('speedyapply', url=other)], 'other-tenant')
    sync.resolve({'url':FORM, 'embedded_source_url':SOURCE})
    sync.resolve({'url':FORM.replace('01.ABC', '02.ABC'), 'embedded_source_url':other})
    assert sync.resolve({'url':SINGLE_SOURCE})['state'] == 'unmatched'


def test_upgrade_leaves_owner_reset_and_its_history_intact(tmp_path):
    store, sync, device, jid = setup(tmp_path)
    store.ingest('speedyapply:SWE:newgrad', [observation('speedyapply', url=SINGLE_SOURCE)], 'variant')
    alias = next(j['id'] for j in store.search()['jobs'] if j['id'] != jid)
    sync.receive(device, receipt())
    sync.resolve({'url':FORM, 'embedded_source_url':SOURCE})
    with store.connect(True) as c:
        c.execute('UPDATE applications SET version=2 WHERE job_id=?', (alias,))
        c.execute("DELETE FROM schema_migrations WHERE name='comeet-verified-source-variants-v1'")
    upgraded = Store(store.path)
    assert upgraded.get_jobs([alias])[0]['id'] == alias
    assert upgraded.get_jobs([alias])[0]['version'] == 2
    with upgraded.connect() as c:
        report = json.loads(c.execute("SELECT report FROM schema_migrations WHERE name='comeet-verified-source-variants-v1'").fetchone()[0])
        assert report['held'] == 1 and report['details'][0]['reason'] == 'owner_reset_conflict'
