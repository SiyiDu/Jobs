import uuid
import pytest

from jobs_radar.board import Board
from jobs_radar.extension_sync import ExtensionSync, EXTENSION_ID
from jobs_radar.store import Store
from jobs_radar.web_inputs import ReceiptRequest
from test_job_availability import payload, undo
from test_store import observation as base_observation

ICIMS_PAGE = 'https://careers-example.icims.com/jobs/search?notFound=1'
ICIMS_JOB = 'https://careers-example.icims.com/jobs/123/job'
GH_PAGE = 'https://example.org/careers/job/?gh_jid=123'
GH_JOB = 'https://job-boards.greenhouse.io/example/jobs/123'
GH_QUOTE = 'Greenhouse job endpoint returned HTTP 404; its board endpoint returned HTTP 200.'
REDIRECT_QUOTE = "The posting redirected to the employer's careers list."


def observation(*, url):
    return {**base_observation(url=url), 'source_id': url}


@pytest.fixture
def redirected(tmp_path):
    store = Store(tmp_path / 'redirected.db')
    sync = ExtensionSync(store)
    device = str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    return store, sync, device


@pytest.mark.parametrize('page,job,code,quote', [
    (ICIMS_PAGE, ICIMS_JOB, 'job_missing', 'Error: The requested job could not be found.'),
    (GH_PAGE, GH_JOB, 'greenhouse_job_missing', GH_QUOTE),
])
def test_redirected_receipt_resolves_removes_reads_back_and_restores(redirected, page, job, code, quote):
    store, sync, device = redirected
    store.ingest('simplify:newgrad', [observation(url=job), observation(url=job.replace('/123', '/456'))], 'fixture')
    p = {**payload(), 'job_url': page, 'posting_url': job, 'code': code, 'quote': quote}
    # The HTTP request envelope must preserve the target all the way to receipt validation.
    p = ReceiptRequest.model_validate(p).model_dump(exclude_none=True)
    result = sync.receive(device, p)
    assert result['state'] == 'removed'
    assert sync.receive(device, p) == result
    assert Board(store).list()['total'] == 1
    removed = Board(store).list(view='trash')['jobs'][0]
    assert removed['review']['evidence'][0]['url'] == page
    assert removed['review']['evidence'][0]['posting_url'] == job
    assert sync.receive(device, undo(p['event_id']))['state'] == 'restored'
    assert Board(store).list()['total'] == 2


def test_missing_original_identity_returns_unmatched_without_using_a_same_company_job(redirected):
    store, sync, device = redirected
    store.ingest('simplify:newgrad', [observation(url=ICIMS_JOB)], 'fixture')
    hint = store.search()['jobs'][0]['id']
    p = {**payload(), 'job_url': ICIMS_PAGE, 'website_job_id': hint,
         'code': 'job_missing', 'quote': 'Error: The requested job could not be found.'}
    assert sync.receive(device, p)['state'] == 'unmatched'
    assert Board(store).list()['total'] == 1


def test_greenhouse_resolves_external_wrapper_and_verified_board_records_together(redirected):
    store, sync, device = redirected
    store.ingest('simplify:newgrad', [observation(url=GH_JOB), observation(url=GH_PAGE)], 'fixture')
    p = {**payload(), 'job_url': GH_PAGE, 'posting_url': GH_JOB, 'code': 'greenhouse_job_missing', 'quote': GH_QUOTE}
    assert sync.receive(device, p)['state'] == 'removed'
    assert Board(store).list()['total'] == 0
    assert sync.receive(device, undo(p['event_id']))['state'] == 'restored'
    assert Board(store).list()['total'] == 2


@pytest.mark.parametrize('board,job', [
    ('https://example.bamboohr.com/careers', 'https://example.bamboohr.com/careers/123'),
    ('https://example.org/careers', 'https://example.org/careers/123456'),
])
def test_redirect_evidence_targets_only_the_listed_original_posting(redirected, board, job):
    store, sync, device = redirected
    store.ingest('simplify:newgrad', [observation(url=board), observation(url=job)], 'fixture')
    board_id = next(row['id'] for row in store.search()['jobs'] if row['apply_url'] == board)
    p = {**payload(), 'job_url': job, 'code': 'redirect_job_missing', 'quote': REDIRECT_QUOTE}
    unknown = {**p, 'job_url': job + '7', 'website_job_id': board_id}
    assert sync.receive(device, unknown)['state'] == 'unmatched'
    assert Board(store).list()['total'] == 2
    p['event_id'] = str(uuid.uuid4())
    assert sync.receive(device, p)['state'] == 'removed'
    assert Board(store).list()['total'] == 1
    assert Board(store).list(view='trash')['jobs'][0]['review']['evidence'][0]['url'] == job


@pytest.mark.parametrize('code,page,target,quote', [
    ('greenhouse_job_missing', GH_PAGE, GH_JOB.replace('/123', '/456'), GH_QUOTE),
    ('greenhouse_job_missing', GH_PAGE, 'https://evil.example/example/jobs/123', GH_QUOTE),
    ('greenhouse_job_missing', GH_PAGE, None, GH_QUOTE),
    ('job_missing', ICIMS_PAGE, ICIMS_JOB.replace('careers-example', 'careers-other'), 'Error: The requested job could not be found.'),
    ('job_missing', ICIMS_PAGE.replace('notFound=1', 'notFound=0'), ICIMS_JOB, 'Error: The requested job could not be found.'),
])
def test_unrelated_or_uncorroborated_posting_targets_are_rejected(redirected, code, page, target, quote):
    store, sync, device = redirected
    store.ingest('simplify:newgrad', [observation(url=GH_JOB), observation(url=ICIMS_JOB)], 'fixture')
    p = {**payload(), 'job_url': page, 'code': code, 'quote': quote}
    if target: p['posting_url'] = target
    with pytest.raises(ValueError): sync.receive(device, p)
    assert Board(store).list()['total'] == 2


def test_matched_submitted_record_is_still_protected(redirected):
    store, sync, device = redirected
    store.ingest('simplify:newgrad', [observation(url=GH_JOB)], 'fixture')
    jid = store.search()['jobs'][0]['id']
    with store.connect(True) as c:
        c.execute("UPDATE applications SET status='submitted' WHERE job_id=?", (jid,))
    p = {**payload(), 'job_url': GH_PAGE, 'posting_url': GH_JOB, 'code': 'greenhouse_job_missing', 'quote': GH_QUOTE}
    assert sync.receive(device, p)['state'] == 'removed'
    assert Board(store).list(view='trash')['total'] == 1
    assert store.get_jobs([jid])[0]['status'] == 'submitted'
