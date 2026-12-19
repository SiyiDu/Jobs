"""Deleted jobs stay listed and restorable; a restore protects the job from every automatic deleter."""
import json
import time
import uuid
from datetime import datetime, timezone

import httpx
import pytest
from starlette.testclient import TestClient

from jobs_radar.board import Board
from jobs_radar.extension_sync import ExtensionSync, EXTENSION_ID
from jobs_radar.luna_provider import MODEL
from jobs_radar.luna_screening import run
from jobs_radar.screening import reopen_automatic_reviews
from jobs_radar.screening_progress import ScreeningProgress
from jobs_radar.server import create_server
from jobs_radar.store import Store
from jobs_radar.web import WebAccess
from test_luna_screening import reply
from test_store import observation

DAY = 86400
ORIGIN = 'http://127.0.0.1:8796'
URL = 'https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Test/Engineer_R123'


def source(key, title, **extra):
    url = 'https://example.org/' + key
    return {**observation(url=url), 'source_id': key, 'source_url': url, 'title': title, **extra}


# Data roles are removed by initial screening, which quotes the title.
SCREENED_OUT = {'Data Scientist': 'data_science', 'Data Analyst': 'data_analyst'}


def screen_out(store, kind='newgrad'):
    board = Board(store)
    for job in board._rows(kind):
        reason = next((r for prefix, r in SCREENED_OUT.items() if job['title'].startswith(prefix)), None)
        if reason:
            board.review(job['id'], kind, 'trash', reason, 'Synthetic screening judgment',
                         [{'url': job['apply_url'], 'quote': job['title'], 'observed_at': '2026-11-13T00:00:00Z'}],
                         job['fingerprint'], job['review_version'] or 0, f'screen-{kind}-{job["id"]}', actor=MODEL)


def set_deleted(store, source_id, at):
    with store.connect(True) as c:
        c.execute('''UPDATE job_screening SET reviewed_at=?,expires_at=?
            WHERE job_id=(SELECT job_id FROM observations WHERE source_id=?)''',
                  (at, None if at is None else at + DAY, source_id))


def restore(board, job, kind='newgrad'):
    return board.review(job['id'], kind, 'restore', 'owner_restore', '用户恢复并人工保留', [],
                        job['fingerprint'], job['review_version'], 'restore-' + job['id'], actor='web-owner')


def screening(store, job_id):
    with store.connect() as c:
        return dict(c.execute('SELECT state,reason,manual_keep FROM job_screening WHERE job_id=?', (job_id,)).fetchone())


def test_deleted_view_lists_every_deletion_newest_first_including_closed_sources(tmp_path):
    store = Store(tmp_path / 'order.sqlite'); board = Board(store)
    rows = [source(key, 'Data Scientist ' + key) for key in ('old', 'new', 'closed', 'undated')]
    store.ingest('simplify:newgrad', rows, 'sync', scoped_only=True)
    screen_out(store)
    now = time.time()
    stamps = {'old': now - 40 * DAY, 'new': now - DAY, 'closed': now - 10 * DAY, 'undated': None}
    for key, at in stamps.items():
        set_deleted(store, key, at)
    store.ingest('simplify:newgrad', [r if r['source_id'] != 'closed' else {**r, 'active': False} for r in rows],
                 'source-closed', scoped_only=True)
    trash = board.list(kind='newgrad', view='trash')
    assert trash['total'] == 4 and board.list(kind='newgrad')['total'] == 0
    assert [j['title'] for j in trash['jobs']] == ['Data Scientist new', 'Data Scientist closed',
                                                   'Data Scientist old', 'Data Scientist undated']
    closed = trash['jobs'][1]
    assert closed['active'] is False
    assert closed['review']['reason'] == 'data_science'
    assert closed['review']['reviewed_at'] == pytest.approx(stamps['closed'])
    # A closed source can still be restored; it simply has no open listing to return to.
    assert restore(board, closed)['state'] == 'keep'
    assert board.list(kind='newgrad', view='trash')['total'] == 3
    assert board.list(kind='newgrad')['total'] == 0


def test_removal_filters_split_automatic_and_manual_deletions_by_time(tmp_path):
    store = Store(tmp_path / 'filters.sqlite'); board = Board(store)
    rows = [source('auto-old', 'Data Scientist'), source('auto-new', 'Data Analyst'), source('manual', 'Software Engineer')]
    store.ingest('simplify:newgrad', rows, 'sync', scoped_only=True)
    screen_out(store)
    job = next(j for j in board._rows('newgrad') if j['title'] == 'Software Engineer')
    board.review(job['id'], 'newgrad', 'trash', 'manual', 'Synthetic owner reason',
                 [{'url': job['apply_url'], 'quote': job['title'], 'observed_at': '2026-11-13T00:00:00Z'}],
                 job['fingerprint'], job['review_version'], 'owner-delete', actor='web-owner')
    now = time.time()
    set_deleted(store, 'auto-old', now - 9 * DAY)
    week = now - 3 * DAY

    def titles(**filters):
        return {j['title'] for j in board.list(kind='newgrad', view='trash', **filters)['jobs']}
    assert titles() == {'Data Scientist', 'Data Analyst', 'Software Engineer'}
    assert titles(removal='automatic') == {'Data Scientist', 'Data Analyst'}
    assert titles(removal='manual') == {'Software Engineer'}
    assert titles(removed_since=week) == {'Data Analyst', 'Software Engineer'}
    assert titles(removal='automatic', removed_since=week) == {'Data Analyst'}
    assert board.list(kind='newgrad', view='trash', removal='automatic', removed_since=week, page_size=1)['total'] == 1
    for bad in ({'removal': 'rules'}, {'removed_since': -1.0}, {'removed_since': float('inf')}, {'removed_since': float('nan')}):
        with pytest.raises(ValueError, match='removal'):
            board.list(kind='newgrad', view='trash', **bad)
    for extra in ({'removal': 'automatic'}, {'removal': 'manual'}, {'removed_since': week}):
        with pytest.raises(ValueError, match='deleted view'):
            board.list(kind='newgrad', view='jobs', **extra)


def test_jobs_endpoint_accepts_removal_filters_only_for_the_deleted_view(tmp_path):
    store = Store(tmp_path / 'http.sqlite')
    store.ingest('simplify:newgrad', [source('ds', 'Data Scientist')], 'sync', scoped_only=True)
    screen_out(store)
    server = create_server(store, ORIGIN)
    with TestClient(server.streamable_http_app(), headers={'X-Jobs-Protocol': '2'}, base_url=ORIGIN) as client:
        WebAccess(store, ORIGIN).approve(client.get('/api/session').json()['request_id'])
        since = str(time.time() - DAY)
        week = client.get('/api/jobs', params={'kind': 'newgrad', 'view': 'trash', 'status': '', 'removal': 'automatic',
                                                'removed_since': since, 'page': '1', 'page_size': '1'})
        assert week.status_code == 200 and week.json()['total'] == 1
        assert client.get('/api/jobs', params={'view': 'trash', 'removal': 'manual'}).json()['total'] == 0
        assert client.get('/api/jobs', params={'view': 'trash', 'removed_since': ''}).json()['total'] == 1
        for params in ({'view': 'trash', 'removed_since': 'soon'}, {'view': 'trash', 'removal': 'all'},
                       {'view': 'jobs', 'removal': 'automatic'}, {'view': 'jobs', 'removed_since': since}):
            assert client.get('/api/jobs', params=params).status_code == 400


def deleted_a_month_ago(tmp_path):
    store = Store(tmp_path / 'restore.sqlite'); board = Board(store)
    store.ingest('simplify:newgrad', [{**observation(url=URL), 'title': 'Data Scientist', 'source_url': URL}],
                 'sync', scoped_only=True)
    screen_out(store)
    job = board.list(view='trash')['jobs'][0]
    assert job['review']['reason'] == 'data_science'
    deleted = time.time() - 30 * DAY
    with store.connect(True) as c:
        c.execute('UPDATE job_screening SET reviewed_at=?,expires_at=?', (deleted, deleted + DAY))
    return store, board, job, deleted


def test_restore_a_month_after_deletion_keeps_the_job_and_records_the_overridden_rule(tmp_path):
    store, board, job, deleted = deleted_a_month_ago(tmp_path)
    assert [j['id'] for j in board.list(view='trash')['jobs']] == [job['id']]
    result = restore(board, job)
    assert result['state'] == 'keep' and result['expires_at'] is None
    kept = board.list()['jobs']
    assert [j['id'] for j in kept] == [job['id']] and kept[0]['review']['manual_keep'] == 1
    assert restore(board, job) == result
    with store.connect() as c:
        audit = c.execute("SELECT actor,payload FROM audit WHERE job_id=? AND event='screening_restore'", (job['id'],)).fetchall()
    assert len(audit) == 1 and audit[0]['actor'] == 'web-owner'
    assert json.loads(audit[0]['payload']) == {'kind': 'newgrad', 'overridden_reason': 'data_science',
                                               'overridden_detail': job['review']['detail'], 'deleted_at': deleted}


def test_restoring_a_posting_listed_in_both_kinds_restores_it_for_the_extension_too(tmp_path):
    # Regression: only the viewed kind came back; the other kind's deletion kept
    # the extension's job lookup reporting the posting as removed.
    store = Store(tmp_path / 'both.sqlite'); board = Board(store)
    row = {**observation(url=URL), 'title': 'Data Scientist', 'source_url': URL}
    store.ingest('simplify:newgrad', [row], 'sync', scoped_only=True)
    store.ingest('simplify:internship', [{**row, 'kind': 'internship'}], 'sync', scoped_only=True)
    screen_out(store)
    screen_out(store, 'internship')
    with store.connect() as c:
        kinds = {r['kind']: r['state'] for r in c.execute('SELECT kind,state FROM job_screening')}
    assert kinds == {'newgrad': 'trash', 'internship': 'trash'}
    sync = ExtensionSync(store)
    assert sync.resolve({'url': URL})['removal']['removed'] is True
    job = board.list(kind='newgrad', view='trash')['jobs'][0]
    restore(board, job)
    with store.connect() as c:
        rows = {r['kind']: (r['state'], r['manual_keep']) for r in c.execute('SELECT kind,state,manual_keep FROM job_screening')}
        audit = [json.loads(r['payload']) for r in c.execute("SELECT payload FROM audit WHERE event='screening_restore'")]
    assert rows == {'newgrad': ('keep', 1), 'internship': ('keep', 1)}
    assert sync.resolve({'url': URL})['removal']['removed'] is False
    assert board.list(kind='internship', view='trash')['total'] == 0
    assert {a['kind'] for a in audit} == {'newgrad', 'internship'}
    assert next(a for a in audit if a['kind'] == 'internship')['restored_with'] == job['id']


@pytest.fixture
def restored(tmp_path):
    store, board, job, _ = deleted_a_month_ago(tmp_path)
    restore(board, job)
    return store, board, job


def test_sync_rules_skip_a_restored_job(restored):
    store, board, job = restored
    changed = {**observation(url=URL), 'title': 'Data Scientist', 'source_url': URL, 'description': 'Changed source text'}
    store.ingest('simplify:newgrad', [changed], 'resync', scoped_only=True)
    assert store.screen_titles() == {'newgrad': 0, 'internship': 0}
    assert screening(store, job['id']) == {'state': 'keep', 'reason': 'owner_restore', 'manual_keep': 1}
    assert board.list()['total'] == 1 and board.list(view='trash')['total'] == 0


def test_model_screening_never_queues_or_removes_a_restored_job(restored):
    store, board, job = restored
    assert board.queue('newgrad')['jobs'] == []
    row = board._rows('newgrad')[0]
    evidence = [{'url': URL, 'quote': 'Data Scientist', 'observed_at': '2026-11-13T00:00:00Z'}]
    with pytest.raises(ValueError, match='Manually kept'):
        board.review(job['id'], 'newgrad', 'trash', 'off_target_role', 'Synthetic model judgment', evidence,
                     row['fingerprint'], row['review_version'], 'model-retrash', actor='gpt-6-luna')
    assert screening(store, job['id'])['state'] == 'keep'


def test_policy_backfill_leaves_a_restored_job_kept(restored):
    store, board, job = restored
    with store.connect(True) as c:
        reopen_automatic_reviews(c)
    assert screening(store, job['id'])['state'] == 'keep'
    assert board.queue('newgrad')['jobs'] == []


def test_extension_closed_page_report_skips_a_restored_job(restored):
    store, board, job = restored
    device = str(uuid.uuid4()); sync = ExtensionSync(store); sync.pair(device, EXTENSION_ID)
    receipt = dict(event_id=str(uuid.uuid4()), proof='ats_unavailable', job_url=URL,
                   observed_at=datetime.now(timezone.utc).isoformat(), code='page_missing',
                   quote="The page you are looking for doesn't exist.")
    result = sync.receive(device, receipt)
    assert result['state'] == 'protected' and result['reason'] == 'manually_kept'
    assert screening(store, job['id'])['state'] == 'keep' and board.list()['total'] == 1


def test_model_run_after_a_source_change_never_sends_a_restored_job(tmp_path):
    store = Store(tmp_path / 'luna.sqlite')

    def rows(summary):
        return [source(str(i), title, description=summary) for i, title in enumerate(['Software Engineer', 'Firmware Engineer'])]
    store.ingest('simplify:newgrad', rows('First summary'), 'seed', scoped_only=True)
    ScreeningProgress(store).initialize(time.time() - 10)
    sent = []

    def handler(request):
        batch = json.loads(json.loads(request.content)['input'])
        sent.extend(r['title'] for r in batch if not r['id'].startswith('company_'))
        return httpx.Response(200, json=reply(batch))
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        run(store, client=client)
    removed = Board(store).list(view='trash')['jobs']
    assert [(j['title'], j['review']['reason']) for j in removed] == [('Firmware Engineer', 'off_target_role')]
    deleted = time.time() - 30 * DAY
    with store.connect(True) as c:
        c.execute("UPDATE job_screening SET reviewed_at=?,expires_at=? WHERE state='trash'", (deleted, deleted + DAY))
    restore(Board(store), removed[0])
    sent.clear()
    store.ingest('simplify:newgrad', rows('Changed summary'), 'changed', scoped_only=True)
    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        run(store, client=client, backfill_company=True)
    assert sent == ['Software Engineer']
    kept = {j['title']: j for j in Board(store).list()['jobs']}
    assert kept['Firmware Engineer']['screening'] == 'keep' and kept['Firmware Engineer']['review']['manual_keep'] == 1
