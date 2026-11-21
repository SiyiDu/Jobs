import json
import uuid

import httpx
import pytest

from jobs_radar.application_records import ApplicationRecords
from jobs_radar.board import Board
from jobs_radar.extension_sync import EXTENSION_ID, ExtensionSync
from jobs_radar.job_match import job_key, posting_key
from jobs_radar.public_posting_identity import register, target
from jobs_radar.store import Store
from test_application_model_v2 import receipt
from test_public_posting_identity import add, run


NUMBER = '1234567001'
LEGACY = f'https://boards.greenhouse.io/embed/job_app?token={NUMBER}'
SCOPED = f'https://job-boards.greenhouse.io/embed/job_app?for=example&token={NUMBER}'
ATS = f'https://job-boards.greenhouse.io/example/jobs/{NUMBER}'
CUSTOM = f'https://example.test/careers/job?gh_jid={NUMBER}'
FOREIGN = CUSTOM.replace('example.test', 'example-labs.test')
WRONG_TENANT = ATS.replace('/example/', '/example-labs/')


def response(*, location=SCOPED, status=301, role_id=NUMBER, board='example', role_board='example',
             public_url=CUSTOM, board_url='https://example.test/careers', preview=False):
    def request_handler(request):
        assert request.method == 'GET'
        if str(request.url) == LEGACY:
            return httpx.Response(status, headers={'Location': location})
        assert str(request.url) == location
        body = {'state': {'loaderData': {
            'root': {'urlToken': board, 'embedded': True, 'isJobPost': True, 'preview': preview,
                     'boardConfiguration': {'job_board_public_url': board_url}},
            'routes/embed.job_app': {'urlToken': role_board, 'jobPostId': int(role_id),
                                    'jobPost': {'title': 'Software Engineer', 'public_url': public_url}},
        }}}
        return httpx.Response(200, text='<script>window.__remixContext = ' + json.dumps(body) + ';</script>')
    return request_handler


def sync_device(store):
    sync = ExtensionSync(store)
    device = str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    return sync, device


def test_alias_uses_owner_confirmed_row_and_keeps_independent_attempt(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, [CUSTOM, LEGACY])
    sync, device = sync_device(store)
    not_started_id = sync.resolve({'url': CUSTOM})['job_id']
    confirmed_id = sync.resolve({'url': LEGACY})['job_id']
    board = Board(store)
    board.mark_submitted(confirmed_id, 0, key='confirmed')
    attempt = sync.receive(device, {**receipt(), 'job_url': ATS})
    with store.connect() as c:
        records_before = [dict(r) for r in c.execute('SELECT * FROM applications ORDER BY job_id')]
        events_before = [dict(r) for r in c.execute('SELECT * FROM application_events ORDER BY event_key')]
    assert sync.resolve({'url': CUSTOM})['queue']['allowed']
    assert not_started_id != confirmed_id
    result = run(store, response())
    assert result['verified'] == 1 and result['merged'] == 1
    assert board.list(status='not_started')['total'] == 0
    assert [job['id'] for job in store.get_jobs([not_started_id, confirmed_id])] == [confirmed_id]
    for url in (LEGACY, SCOPED, ATS, CUSTOM):
        resolved = sync.resolve({'url': url})
        assert resolved['job_id'] == confirmed_id
        assert resolved['application']['confirmed'] and not resolved['queue']['allowed']
    with store.connect() as c:
        assert [dict(r) for r in c.execute('SELECT * FROM applications ORDER BY job_id')] == records_before
        assert [dict(r) for r in c.execute('SELECT * FROM application_events ORDER BY event_key')] == events_before
    records = ApplicationRecords(store).list()['applications']
    assert len(records) == 2
    assert not next(r for r in records if r['id'] == attempt['application_id'])['submission']['confirmed']
    assert run(store, response())['checked'] == 0


@pytest.mark.parametrize('first', [LEGACY, ATS])
def test_external_first_keeps_both_ids_and_projects_existing_receipt(tmp_path, first):
    store = Store(tmp_path / 'jobs.sqlite')
    sync, device = sync_device(store)
    results = {}
    for url in (first, ATS if first == LEGACY else LEGACY):
        proof = 'ats_confirmation' if url == LEGACY else 'submit_attempt'
        results[url] = sync.receive(device, {**receipt(proof), 'job_url': url})['application_id']
    before = {row['id']: row['submission'] for row in ApplicationRecords(store).list()['applications']}
    add(store, [CUSTOM])
    assert run(store, response())['verified'] == 1
    assert Board(store).list(status='not_started')['total'] == 0
    job = sync.resolve({'url': CUSTOM})
    assert job['application']['id'] == results[LEGACY] and job['application']['confirmed']
    after = {row['id']: row['submission'] for row in ApplicationRecords(store).list()['applications']}
    assert after == before


def test_an_existing_unconfirmed_attempt_is_protected_without_confirming_it(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    sync, device = sync_device(store)
    attempt = sync.receive(device, {**receipt(), 'job_url': LEGACY})
    add(store, [CUSTOM])
    assert run(store, response())['verified'] == 1
    row = sync.resolve({'url': CUSTOM})
    assert row['application']['id'] == attempt['application_id']
    assert row['application']['submitted'] and not row['application']['confirmed']
    assert not row['queue']['allowed'] and Board(store).list(status='unsubmitted')['total'] == 0


def test_a_copied_number_or_brand_hint_cannot_join_another_employer(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, [LEGACY, CUSTOM])
    assert run(store, response())['verified'] == 1
    sync, _ = sync_device(store)
    hint = sync.resolve({'url': CUSTOM})['job_id']
    for url in (FOREIGN, WRONG_TENANT, CUSTOM.replace(NUMBER, '1234567002')):
        assert sync.resolve({'url': url, 'website_job_id': hint}) == {'state': 'unmatched', 'application': None}


@pytest.mark.parametrize('public_url', [FOREIGN, CUSTOM.replace(NUMBER, '1234567002'),
    CUSTOM + f'&gh_jid={NUMBER}', CUSTOM.replace('https://', 'http://')])
def test_board_and_job_must_agree_before_admitting_the_employer_site(tmp_path, public_url):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, [LEGACY, CUSTOM, FOREIGN])
    report = run(store, response(public_url=public_url))
    assert report['verified'] == 1 and report['merged'] == 0
    with store.connect() as c:
        assert posting_key(LEGACY, c) == posting_key(ATS, c)
        assert posting_key(CUSTOM, c) == job_key(CUSTOM)
        assert posting_key(FOREIGN, c) == job_key(FOREIGN)


@pytest.mark.parametrize('changes', [
    {'location': SCOPED.replace(NUMBER, '1234567002')}, {'location': FOREIGN},
    {'location': SCOPED + '&for=another'}, {'status': 302},
    {'role_id': '1234567002'}, {'board': 'another'}, {'role_board': 'another'}, {'preview': True},
])
def test_wrong_redirect_or_posting_evidence_changes_no_aliases(tmp_path, changes):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, [LEGACY, CUSTOM])
    assert run(store, response(**changes))['unavailable'] == 1
    with store.connect() as c:
        assert posting_key(LEGACY, c) == job_key(LEGACY)
        assert posting_key(CUSTOM, c) == job_key(CUSTOM)


def test_existing_alias_ownership_cannot_be_replaced(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, [LEGACY, CUSTOM])
    old_key = job_key(WRONG_TENANT)
    with store.connect(True) as c:
        register(c, dict(raw_key=job_key(CUSTOM), canonical_key=old_key,
                         endpoint=WRONG_TENANT, response_sha256='fixture', checked_at=1))
    assert run(store, response())['conflicts'] == 1
    with store.connect() as c:
        assert posting_key(CUSTOM, c) == old_key
        assert posting_key(LEGACY, c) == job_key(LEGACY)
        assert posting_key(ATS, c) == job_key(ATS)


def test_existing_group_root_cannot_become_a_second_hop(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, [LEGACY, CUSTOM])
    mirror = 'https://jobs.lever.co/example/88888888-7777-4888-aaaa-bbbbbbbbbbbb'
    with store.connect(True) as c:
        register(c, dict(raw_key=job_key(mirror), canonical_key=job_key(ATS),
                         endpoint=ATS, response_sha256='fixture', checked_at=1))
    assert run(store, response())['conflicts'] == 1
    with store.connect() as c:
        assert posting_key(mirror, c) == posting_key(ATS, c) == job_key(ATS)
        assert posting_key(LEGACY, c) == job_key(LEGACY)
        assert posting_key(CUSTOM, c) == job_key(CUSTOM)


def test_occupied_application_preserves_both_job_rows_and_holds_submission(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, [LEGACY, CUSTOM])
    sync, device = sync_device(store)
    custom = sync.resolve({'url': CUSTOM})['job_id']
    sync.receive(device, {**receipt('ats_confirmation'), 'job_url': LEGACY})
    with store.connect(True) as c:
        c.execute("UPDATE applications SET status='in_progress',version=1 WHERE job_id=?", (custom,))
        before = [dict(r) for r in c.execute('SELECT * FROM applications ORDER BY job_id')]
    result = run(store, response())
    assert result['verified'] == 1 and result['held'] == 1
    with store.connect() as c:
        assert not c.execute('SELECT 1 FROM job_aliases').fetchone()
        assert [dict(r) for r in c.execute('SELECT * FROM applications ORDER BY job_id')] == before
    assert not sync.resolve({'url': CUSTOM})['queue']['allowed']


@pytest.mark.parametrize('url', [SCOPED, ATS, LEGACY + f'&token={NUMBER}', LEGACY + '&for=',
    LEGACY.replace('boards.greenhouse.io', 'boards.greenhouse.io.example.test'),
    LEGACY.replace('boards.greenhouse.io', 'job-boards.eu.greenhouse.io'), LEGACY + '#another'])
def test_only_known_token_only_routes_schedule_the_lookup(url):
    assert target(url) is None
