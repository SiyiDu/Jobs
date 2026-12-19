import uuid
from datetime import datetime, timedelta, timezone

import pytest

from jobs_radar.store import Store
from jobs_radar.management import Management
from jobs_radar.board import Board
from jobs_radar.application_records import read, ApplicationRecords
from jobs_radar.application_links import reconcile
from jobs_radar.extension_sync import ExtensionSync, EXTENSION_ID
from jobs_radar.job_match import job_key
from jobs_radar.profiles import ProfileConflict
from test_application_model_v2 import receipt
from test_store import observation

URL='https://hpe.wd5.myworkdayjobs.com/en-US/jobsathpe/job/San-Jose/AI-Workflow_1211885'
ALIAS=URL.replace('San-Jose','San-Jose%2C-California')

def record(url=ALIAS,status='applied'):
    return dict(jobTitle='AI Workflow',jobLink=url,companyName='HPE',companyLink='',
                date='2026-09-18T12:00:00Z',status=status,profileName='Newgrad')


def test_company_careers_home_is_metadata_not_a_posting_identity(tmp_path):
    from jobs_radar.application_records import validate
    value = {**record(), 'companyLink': 'https://job-boards.greenhouse.io/example'}
    assert job_key(value['companyLink']) is None
    store = Store(tmp_path / 'company.sqlite')
    ApplicationRecords(store).mutate([{'action': 'create', 'value': value}], 'company-home')
    assert ApplicationRecords(store).list()['applications'][0]['companyLink'] == value['companyLink']
    for url in ['javascript:alert(1)', 'https://user:secret@example.test/', 'https://example.test:invalid', 'https://bad host/']:
        with pytest.raises(ValueError, match='company URL'):
            validate({**value, 'companyLink': url})

def test_external_record_then_later_ingestion_and_duplicate_preserves_progress(tmp_path):
    s=Store(tmp_path/'r.db');m=Management(s)
    ApplicationRecords(s).mutate([dict(action='create',value=record(status='interview'))],'external-create')
    with s.connect() as c:assert c.execute('SELECT count(*) FROM jobs').fetchone()[0]==0
    s.ingest('speedyapply:newgrad:swe',[observation('speedyapply',url=URL)],'test')
    with s.connect() as c:assert c.execute('SELECT status FROM applications').fetchone()[0]=='submitted_unconfirmed'
    snap=m.snapshot()['appliedList']
    assert snap['value'][0]['job'] is not None
    assert snap['value'][0]['job']['title']
    with pytest.raises(ProfileConflict):ApplicationRecords(s).mutate([dict(action='create',value=record(URL))],'duplicate-create')
    result=m.snapshot()
    assert len(result['appliedList']['value'])==1
    assert result['appliedList']['value'][0]['status']=='interview'


def test_ingest_builds_one_job_index_for_all_external_records(tmp_path, monkeypatch):
    import jobs_radar.application_links as records
    import jobs_radar.job_match as matching
    s=Store(tmp_path/'r.db')
    others=[record(ALIAS.replace('hpe.wd5',f'other{n}.wd5')) for n in range(3)]
    ApplicationRecords(s).mutate([dict(action='create',value=v) for v in [*others,record(status='interview')]],'external-create')
    calls=[]
    original=records.job_index
    def counted(c, **options):
        calls.append(1)
        return original(c, **options)
    # Count both the ingest index and a possible rebuild in reconciliation.
    monkeypatch.setattr(matching, 'job_index', counted)
    monkeypatch.setattr(records, 'job_index', counted)
    s.ingest('speedyapply:newgrad:swe',[observation('speedyapply',url=URL)],'test')
    assert len(calls)==1
    with s.connect() as c:
        assert c.execute("SELECT status FROM applications WHERE job_id NOT LIKE 'external:%'").fetchall()[0][0]=='submitted_unconfirmed'
        assert c.execute("SELECT count(*) FROM applications WHERE job_id LIKE 'external:%'").fetchone()[0]==3


def test_manual_confirmation_adds_record_and_undo_stays_undone(tmp_path):
    s=Store(tmp_path/'r.db');s.ingest('speedyapply:newgrad:swe',[observation('speedyapply',url=URL)],'test')
    with s.connect() as c:jid=c.execute('SELECT id FROM jobs').fetchone()[0]
    b=Board(s);b.mark_submitted(jid,0,key='manual-record')
    with s.connect() as c:
        rows=read(c);assert len(rows)==1 and rows[0]['jobLink']==URL
    b.undo_submitted(jid,1,'undo-record')
    with s.connect(True) as c:
        assert read(c)==[];assert reconcile(c)==0
        assert c.execute('SELECT status FROM applications').fetchone()[0]=='not_started'

def test_manual_record_updates_source_alias_and_undo_restores_both(tmp_path):
    s=Store(tmp_path/'r.db');s.ingest('speedyapply:newgrad:swe',[observation('speedyapply',url=URL)],'test')
    s.ingest('simplify:newgrad',[observation(url=ALIAS)],'alias')
    with s.connect() as c:
        ids=[r[0] for r in c.execute('SELECT id FROM jobs')];assert len(ids)==1
    b=Board(s);b.mark_submitted(ids[0],0,key='manual-alias')
    with s.connect() as c:
        assert len(read(c))==1
        assert {r[0] for r in c.execute('SELECT status FROM applications')}=={'submitted'}
    b.undo_submitted(ids[0],1,'undo-alias')
    with s.connect(True) as c:
        assert read(c)==[];assert reconcile(c)==0
        assert {r[0] for r in c.execute('SELECT status FROM applications')}=={'not_started'}

def test_history_links_matching_company_without_open_tracking(tmp_path):
    s=Store(tmp_path/'r.db');s.ingest('speedyapply:newgrad:swe',[observation('speedyapply',url=URL)],'test')
    ApplicationRecords(s).mutate([dict(action='create',value=record(ALIAS.replace('hpe.wd5','other.wd5')))],'other-company')
    with s.connect() as c:assert c.execute('SELECT status FROM applications').fetchone()[0]=='not_started'
    ApplicationRecords(s).mutate([dict(action='create',value=record())],'matching-company')
    with s.connect() as c:assert c.execute('SELECT status FROM applications').fetchone()[0]=='submitted_unconfirmed'

def test_match_rules_company_scope_and_application_paths():
    assert job_key(URL)==job_key(ALIAS)
    assert job_key(URL)!=job_key(URL.replace('hpe.wd5','other.wd5'))
    assert job_key('https://jobs.ashbyhq.com/acme/123/application')==job_key('https://jobs.ashbyhq.com/acme/123')
    assert job_key('https://jobs.ashbyhq.com/acme/123')!=job_key('https://jobs.ashbyhq.com/other/123')
    assert job_key('https://boards.greenhouse.io/acme/jobs/123')==job_key('https://job-boards.greenhouse.io/acme/jobs/123?gh_src=test')
    assert job_key('https://job-boards.greenhouse.io/acme/jobs/123')!=job_key('https://job-boards.greenhouse.io/other/jobs/123')


def test_external_applications_remain_visible_without_any_job_rows(tmp_path):
    s=Store(tmp_path/'external.db')
    rows=ApplicationRecords(s)
    for i in range(3):
        rows.mutate([dict(action='create',value=record(f'https://jobs.ashbyhq.com/outside/{i}'))],f'new-external-{i}')
    snapshot=Management(s).snapshot()['appliedList']['value']
    assert len(snapshot)==3
    assert all(r['job'] is None for r in snapshot)
    assert len({r['id'] for r in snapshot})==3


@pytest.fixture
def recorded_attempt(tmp_path):
    store = Store(tmp_path / 'attempt.sqlite')
    store.ingest('simplify:internship', [observation(url=URL)], 'test')
    sync = ExtensionSync(store)
    device = str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    return store, sync, device


def pending_correction(store, sync, device, *, proof='submit_attempt', url=ALIAS):
    attempted = datetime.now(timezone.utc) - timedelta(hours=1)
    result = sync.receive(device, {**receipt(proof), 'job_url': url, 'observed_at': attempted.isoformat()})
    app, = ApplicationRecords(store).list()['applications']
    jid = result['job_id']
    change = dict(action='confirm', application_id=app['id'], expected_version=app['version'],
        value=dict(job_id=jid, expected_job_version=store.get_jobs([jid])[0]['version'],
                   source_url=URL, observed_at=datetime.now(timezone.utc).isoformat(),
                   reference='Candidate Home displayed Application Received for this requisition'))
    return app, change


def test_bound_correction_keeps_id_date_attempt_and_progress_and_replays(recorded_attempt):
    store, sync, device = recorded_attempt
    old, change = pending_correction(store, sync, device, url=ALIAS + '/apply/applyManually')
    records = ApplicationRecords(store)
    result = records.mutate([change], 'confirm-bound')
    assert records.mutate([change], 'confirm-bound') == result == {'changed': [old['id']]}
    new, = records.list()['applications']
    assert {k: new[k] for k in ('id', 'job_id', 'date', 'progress')} == {
        k: old[k] for k in ('id', 'job_id', 'date', 'progress')}
    assert new['submission']['attempted_at'] == old['submission']['attempted_at']
    assert new['submission']['confirmed_at'] == datetime.fromisoformat(change['value']['observed_at']).timestamp()
    assert new['version'] == old['version'] + 1
    job, = store.get_jobs([old['job_id']])
    assert job['version'] == change['value']['expected_job_version'] + 1
    assert [e['type'] for e in job['evidence']] == ['submit_attempt', 'official_success']
    assert not sync.resolve({'url': ALIAS})['queue']['allowed']
    with store.connect() as c:
        assert c.execute('SELECT count(*) FROM official_posting_aliases').fetchone()[0] == 0
        assert c.execute("SELECT count(*) FROM application_events WHERE kind='record_edit'").fetchone()[0] == 1


@pytest.mark.parametrize('source_url', [URL.replace('1211885', '1211886'),
    URL.replace('hpe.wd5', 'different.wd5'), 'https://hpe.wd5.myworkdayjobs.com/en-US/jobsathpe/userHome',
    URL + '-1'])
def test_bound_correction_rejects_another_posting_or_portal(recorded_attempt, source_url):
    store, sync, device = recorded_attempt
    old, change = pending_correction(store, sync, device)
    change['value']['source_url'] = source_url
    records = ApplicationRecords(store)
    with pytest.raises(ValueError):
        records.mutate([change], 'different-posting')
    assert records.list()['applications'] == [old]


def test_bound_correction_checks_both_versions_and_idempotency_payload(recorded_attempt):
    store, sync, device = recorded_attempt
    old, change = pending_correction(store, sync, device)
    records = ApplicationRecords(store)
    with pytest.raises(ProfileConflict):
        records.mutate([{**change, 'expected_version': old['version'] - 1}], 'correction')
    with pytest.raises(ProfileConflict):
        records.mutate([{**change, 'value': {**change['value'], 'expected_job_version': 0}}], 'correction')
    assert records.list()['applications'] == [old]
    records.mutate([change], 'correction')
    with pytest.raises(ValueError, match='different'):
        records.mutate([{**change, 'value': {**change['value'], 'reference': 'Another reference'}}], 'correction')
    latest = records.list()['applications'][0]
    job, = store.get_jobs([old['job_id']])
    with pytest.raises(ValueError, match='unconfirmed'):
        records.mutate([{**change, 'expected_version': latest['version'],
                         'value': {**change['value'], 'expected_job_version': job['version']}}], 'second-confirmation')
    assert records.list()['applications'] == [latest]


@pytest.mark.parametrize('problem', ['tracked_only', 'older_receipt', 'record_url', 'attempt_url', 'source', 'duplicate'])
def test_bound_correction_rejects_conflicting_or_missing_attempt_evidence(recorded_attempt, problem):
    store, sync, device = recorded_attempt
    old, change = pending_correction(store, sync, device,
                                     proof='tracker_record' if problem == 'tracked_only' else 'submit_attempt')
    jid = old['job_id']
    sibling = URL.replace('1211885', '1211886')
    with store.connect(True) as c:
        if problem == 'older_receipt':
            before = datetime.fromtimestamp(old['submission']['attempted_at'], timezone.utc) - timedelta(seconds=1)
            change['value']['observed_at'] = before.isoformat()
        elif problem == 'record_url':
            c.execute("UPDATE applications SET record=json_set(record,'$.jobLink',?) WHERE job_id=?", (sibling, jid))
        elif problem == 'attempt_url':
            c.execute("UPDATE applications SET evidence=json_set(evidence,'$[0].reference',?) WHERE job_id=?", (sibling, jid))
        elif problem == 'source':
            c.execute("UPDATE observations SET payload=json_set(payload,'$.apply_url',?) WHERE job_id=?", (sibling, jid))
        elif problem == 'duplicate':
            c.execute('''INSERT INTO applications(job_id, application_id, job_key, status, record)
                SELECT 'external:second', 'second', job_key, status, record FROM applications WHERE job_id=?''', (jid,))
    records = ApplicationRecords(store)
    before = records.list()
    with pytest.raises(ValueError):
        records.mutate([change], 'invalid-evidence')
    assert records.list() == before


@pytest.mark.parametrize('url', ['https://example.com/careers', 'https://example.com/?gh_jid=123456',
                                'https://jobs.ashbyhq.com/employer', 'https://jobs.lever.co/employer/apply'])
def test_bound_correction_does_not_accept_same_generic_url(tmp_path, url):
    store = Store(tmp_path / 'generic.sqlite')
    store.ingest('simplify:internship', [observation(url=url)], 'test')
    sync = ExtensionSync(store)
    device = str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    old, change = pending_correction(store, sync, device, url=url)
    change['value']['source_url'] = url
    records = ApplicationRecords(store)
    with pytest.raises(ValueError, match='scoped official posting'):
        records.mutate([change], 'generic-url')
    assert records.list()['applications'] == [old]


@pytest.mark.parametrize('occupied', [False, True])
def test_correction_cannot_attach_an_unbound_non_comeet_record(recorded_attempt, occupied):
    store, sync, device = recorded_attempt
    unlisted = URL.replace('1211885', '1211886')
    external = sync.receive(device, {**receipt(), 'job_url': unlisted})
    records = ApplicationRecords(store)
    app, = records.list()['applications']
    assert external['job_id'].startswith('external:')
    if occupied:
        sync.receive(device, {**receipt(), 'job_url': URL})
    job, = store.search()['jobs']
    change = dict(action='confirm', application_id=app['id'], expected_version=app['version'],
        value=dict(job_id=job['id'], expected_job_version=job['version'], source_url=URL,
                   observed_at=datetime.now(timezone.utc).isoformat(), reference='Test receipt'))
    before = records.list()
    with pytest.raises(ValueError):
        records.mutate([change], 'no-new-binding')
    assert records.list() == before


def test_one_refreshed_candidate_does_not_make_an_ambiguous_link_unique(tmp_path):
    from jobs_radar.application_records import upsert
    from test_job_duplicates import legacy_pair, URL as ambiguous_url
    s = Store(tmp_path / 'ambiguous.sqlite')
    with s.connect(True) as c:
        value = upsert(c, record(ambiguous_url))
    first, second = legacy_pair(s)
    # Construct the older, unresolved pair before the current collection batch.
    with s.connect(True) as c:
        c.execute("UPDATE application_links SET job_id='external:'||? WHERE job_id=?",(value['id'],first))
        c.execute('INSERT INTO application_links(job_id, job_key) VALUES(?,?)',(first, job_key(ambiguous_url)))
        assert reconcile(c, [second]) == 0
        assert c.execute('SELECT job_id FROM applications WHERE application_id=?',(value['id'],)).fetchone()[0].startswith('external:')
