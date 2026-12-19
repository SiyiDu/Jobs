"""A verified new source inherits an existing application without another receipt."""
import json

import pytest

from jobs_radar.application_records import ApplicationRecords
from jobs_radar.board import Board
from jobs_radar.store import Store
from test_comeet_identity import setup, receipt, FORM, SOURCE
from test_store import observation

VARIANT = 'https://example.com/open-position?software-engineer&another-role&uid=12.DEF&uid=77.BBB'
MIGRATION = 'verified-posting-source-reconciliation-v1'


def existing_receipt(tmp_path, *, undo=False):
    store, sync, device, jid = setup(tmp_path)
    sync.receive(device, receipt(embedded_source_url=SOURCE))
    if not undo:
        with store.connect(True) as c:
            c.execute('UPDATE owner_submission_undo SET expires=0')
    return store, sync, jid


def collect_variant(store, url=VARIANT):
    row = observation('speedyapply', url=url)
    store.ingest('speedyapply:AI:newgrad', [row], 'changed-source')
    return row, next(j['id'] for j in store.search()['jobs'] if j['status'] == 'not_started')


def ledger(store):
    with store.connect() as c:
        return {table: [dict(r) for r in c.execute(f'SELECT * FROM {table} ORDER BY 1')]
                for table in ('applications', 'application_events')}


def test_verified_multi_id_source_inherits_receipt_and_survives_collection(tmp_path):
    store, sync, jid = existing_receipt(tmp_path)
    row, alias = collect_variant(store)
    before = ledger(store)
    original, = ApplicationRecords(store).list()['applications']
    result = sync.resolve({'url': FORM, 'embedded_source_url': VARIANT})
    assert result['job_id'] == jid and result['job_ids'] == [jid]
    assert result['application']['confirmed'] and not result['queue']['allowed']
    assert ledger(store) == before
    assert store.get_jobs([alias])[0]['id'] == jid
    assert store.search(statuses=['not_started'])['jobs'] == []
    assert Board(store).list()['total'] == 0
    assert len(store.get_jobs([jid])[0]['all_sources']) == 2
    for _ in range(2):
        store.ingest('speedyapply:AI:newgrad', [row], 'repeat-source')
        assert Board(store).list()['total'] == 0
        current, = ApplicationRecords(store).list()['applications']
        assert {k: v for k, v in current.items() if k != 'job'} == {k: v for k, v in original.items() if k != 'job'}
    # Reading/binding again is idempotent, and stale source IDs stay blocked.
    assert sync.resolve({'url': FORM, 'embedded_source_url': VARIANT})['application']['confirmed']
    assert not sync.resolve({'url': VARIANT, 'website_job_id': alias})['queue']['allowed']
    with store.connect() as c:
        assert c.execute("SELECT count(*) FROM audit WHERE event='source_alias_consolidation'").fetchone()[0] == 1


@pytest.mark.parametrize('protection', ['owner_reset', 'different_record', 'conflicting_status'])
def test_binding_does_not_overwrite_processed_or_reset_sources(tmp_path, protection):
    store, sync, jid = existing_receipt(tmp_path)
    row, alias = collect_variant(store)
    with store.connect(True) as c:
        if protection == 'owner_reset':
            c.execute('UPDATE applications SET version=2 WHERE job_id=?', (alias,))
        elif protection == 'different_record':
            c.execute("UPDATE applications SET application_id='another-inventory-record' WHERE job_id=?", (alias,))
        else:
            c.execute("UPDATE applications SET status='needs_input',version=2 WHERE job_id=?", (alias,))
    before = ledger(store)
    sync.resolve({'url': FORM, 'embedded_source_url': VARIANT})
    assert ledger(store) == before
    store.ingest('speedyapply:AI:newgrad', [row], 'repeat-source')
    assert store.get_jobs([alias])[0]['id'] == alias
    assert store.get_jobs([jid])[0]['status'] == 'submitted'


def test_untouched_source_joins_during_undo_window_and_undo_still_restores(tmp_path):
    store, sync, jid = existing_receipt(tmp_path, undo=True)
    row, alias = collect_variant(store)
    sync.resolve({'url': FORM, 'embedded_source_url': VARIANT})
    # A submitted posting is not listed again as new during its undo window.
    assert store.get_jobs([alias])[0]['id'] == jid
    assert store.search(statuses=['not_started'])['jobs'] == []
    assert Board(store).list()['total'] == 0
    with store.connect() as c:
        version = c.execute('SELECT version FROM applications WHERE job_id=?', (jid,)).fetchone()[0]
    restored = Board(store).undo_submitted(jid, version, 'undo-after-join')
    assert restored['status'] == 'not_started'
    jobs = store.search(statuses=['not_started'])['jobs']
    assert [j['id'] for j in jobs] == [jid]


@pytest.mark.parametrize('form', [FORM.replace('01.ABC', '02.ABC'), FORM.replace('12.DEF', '77.BBB')])
def test_equal_title_or_uid_does_not_cross_tenants_or_positions(tmp_path, form):
    store, sync, jid = existing_receipt(tmp_path)
    _, alias = collect_variant(store)
    sync.resolve({'url': form, 'embedded_source_url': VARIANT})
    assert store.get_jobs([alias])[0]['status'] == 'not_started'
    assert store.get_jobs([jid])[0]['status'] == 'submitted'


def test_upgrade_repairs_already_verified_sources_once_without_changing_ledger(tmp_path, monkeypatch):
    store, sync, jid = existing_receipt(tmp_path)
    _, alias = collect_variant(store)
    # Recreate the old release: identity binding succeeded, sources stayed split.
    with monkeypatch.context() as patch:
        patch.setattr('jobs_radar.application_links.consolidate', lambda *a, **k: None)
        sync.resolve({'url': FORM, 'embedded_source_url': VARIANT})
    before = ledger(store)
    with store.connect(True) as c:
        c.execute('DELETE FROM schema_migrations WHERE name=?', (MIGRATION,))
    upgraded = Store(store.path)
    assert upgraded.get_jobs([alias])[0]['id'] == jid
    assert ledger(upgraded) == before
    assert Board(upgraded).list()['total'] == 0
    with upgraded.connect() as c:
        report = json.loads(c.execute('SELECT report FROM schema_migrations WHERE name=?', (MIGRATION,)).fetchone()[0])
        assert report['mergeable'] == 1 and report['held'] == 0
    Store(store.path)
    assert ledger(upgraded) == before
    with upgraded.connect() as c:
        assert c.execute("SELECT count(*) FROM audit WHERE event='source_alias_consolidation'").fetchone()[0] == 1
