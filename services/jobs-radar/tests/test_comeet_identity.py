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
