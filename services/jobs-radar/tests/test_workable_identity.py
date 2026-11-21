import json
import uuid

import httpx
import pytest

from jobs_radar import workable_identity
from jobs_radar.board import Board
from jobs_radar.extension_sync import EXTENSION_ID, ExtensionSync
from jobs_radar.job_match import job_key
from jobs_radar.store import Store
from test_application_model_v2 import receipt
from test_public_posting_identity import add, run


CODE = 'AB12CD34EF'
OTHER_CODE = 'FE98DC76BA'
SHORT_URL = f'https://apply.workable.com/j/{CODE}'
POSTING_URL = f'https://apply.workable.com/employer-one/j/{CODE}'
OTHER_COMPANY = POSTING_URL.replace('employer-one', 'employer-two')


def head_canonical(url):
    return f'<html><head><link rel="canonical" href="{url}"></head></html>'.encode()


@pytest.mark.parametrize('suffix', ['', '/', '?utm_source=feed', '/apply/', '/application'])
def test_short_routes_use_the_observed_shortcode(suffix):
    assert workable_identity.short_posting(SHORT_URL + suffix) == CODE


@pytest.mark.parametrize('url', [
    POSTING_URL, SHORT_URL.replace('https:', 'http:'), SHORT_URL + '#redirect',
    SHORT_URL.replace('.com/', '.com:443/'), SHORT_URL.replace('.com/', '.com.example/'),
    SHORT_URL.replace('apply.workable.com', 'user@apply.workable.com'), SHORT_URL + '/extra',
    SHORT_URL.replace('/j/', '/jobs/'), SHORT_URL.replace(CODE, 'AB%31CD34EF'),
])
def test_other_routes_are_not_short_postings(url):
    assert workable_identity.short_posting(url) is None


@pytest.mark.parametrize(('status', 'location'), [
    (301, f'/employer-one/j/{CODE}'),
    (308, POSTING_URL + '/'),
])
def test_permanent_redirect_and_matching_canonical_bind_only_the_verified_routes(status, location):
    destination = workable_identity.permanent_redirect(SHORT_URL, status, location)
    canonical, keys = workable_identity.evidence(head_canonical(POSTING_URL), CODE, destination)
    assert json.loads(canonical) == ['apply.workable.com', 'workable', '@official', 'employer-one', CODE]
    assert keys == {job_key(SHORT_URL), job_key(POSTING_URL)}
    assert job_key(OTHER_COMPANY) not in keys


@pytest.mark.parametrize(('status', 'location'), [
    (302, POSTING_URL), (307, POSTING_URL), (301, ''),
    (301, SHORT_URL), (301, POSTING_URL.replace(CODE, OTHER_CODE)),
    (301, POSTING_URL.replace(CODE, CODE.lower())),
    (301, POSTING_URL.replace('https:', 'http:')),
    (301, POSTING_URL.replace('.com/', '.com.example/')),
    (301, POSTING_URL.replace('apply.workable.com', 'another@apply.workable.com')),
    (301, f'//attacker.example/employer-one/j/{CODE}'),
    (301, POSTING_URL + '?next=/elsewhere'), (301, POSTING_URL + '/apply'),
])
def test_redirect_rejects_changed_host_code_route_or_temporary_location(status, location):
    with pytest.raises(ValueError, match='posting_redirect_identity'):
        workable_identity.permanent_redirect(SHORT_URL, status, location)


@pytest.mark.parametrize('body', [
    b'<html><head><title>Software Engineer</title></head></html>',
    head_canonical(OTHER_COMPANY),
    head_canonical(POSTING_URL.replace(CODE, OTHER_CODE)),
    head_canonical(POSTING_URL.replace('https:', 'http:')),
    head_canonical(POSTING_URL) * 2,
    f'<html><body><link rel="canonical" href="{POSTING_URL}"></body></html>'.encode(),
    f'<head><link rel="canonical" href="{POSTING_URL}" href="{OTHER_COMPANY}"></head>'.encode(),
])
def test_missing_or_conflicting_canonical_is_not_evidence(body):
    with pytest.raises(ValueError, match='posting_identity_mismatch'):
        workable_identity.evidence(body, CODE, POSTING_URL)


def test_short_page_cannot_supply_its_own_alias():
    with pytest.raises(ValueError, match='posting_identity_mismatch'):
        workable_identity.evidence(head_canonical(POSTING_URL), CODE, SHORT_URL)


@pytest.mark.parametrize('submitted_url', [SHORT_URL, POSTING_URL + '/apply/'])
def test_existing_receipt_protects_both_verified_urls(tmp_path, submitted_url):
    path = tmp_path / 'jobs.sqlite'
    store = Store(path)
    other_posting = POSTING_URL.replace(CODE, OTHER_CODE)
    add(store, [SHORT_URL + '?utm_source=collection', POSTING_URL, OTHER_COMPANY, other_posting])
    sync, device = ExtensionSync(store), str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    sync.receive(device, {**receipt('ats_confirmation'), 'job_url': submitted_url})
    with store.connect() as c:
        assert c.execute('SELECT count(*) FROM official_posting_aliases').fetchone()[0] == 0
        application = dict(c.execute('SELECT * FROM applications').fetchone())
        events = [dict(row) for row in c.execute('SELECT * FROM application_events ORDER BY event_key')]
        original_ids = {row['source_id']: row['job_id'] for row in
                        c.execute('SELECT source_id,job_id FROM observations')}

    def official_pages(request):
        if str(request.url) == SHORT_URL:
            return httpx.Response(301, headers={'Location': f'/employer-one/j/{CODE}'})
        assert str(request.url) == POSTING_URL
        return httpx.Response(200, content=head_canonical(POSTING_URL))

    store = Store(path)
    result = run(store, official_pages)
    assert result['merged'] == result['verified'] == 1
    assert Board(store).list(status='submitted')['total'] == 1
    assert Board(store).list(status='not_started')['total'] == 2
    sync = ExtensionSync(store)
    left, right = (sync.resolve({'url': url}) for url in (SHORT_URL, POSTING_URL + '/apply/'))
    assert left['job_id'] == right['job_id']
    assert all(not resolved['queue']['allowed'] for resolved in (left, right))
    assert set(left['identity_job_keys']) >= {job_key(SHORT_URL), job_key(POSTING_URL)}
    assert {job['id'] for job in store.get_jobs([original_ids['0'], original_ids['1']])} == {left['job_id']}
    with store.connect() as c:
        assert dict(c.execute('SELECT * FROM applications').fetchone()) == application
        assert [dict(row) for row in c.execute('SELECT * FROM application_events ORDER BY event_key')] == events
    assert run(store, official_pages)['checked'] == 0


@pytest.mark.parametrize(('status', 'canonical'), [(302, POSTING_URL), (301, OTHER_COMPANY)])
def test_refresh_rejects_temporary_redirect_or_unverified_company(tmp_path, status, canonical):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, [SHORT_URL, POSTING_URL, OTHER_COMPANY])

    def unverified_pages(request):
        if str(request.url) == SHORT_URL:
            return httpx.Response(status, headers={'Location': POSTING_URL})
        assert status == 301 and str(request.url) == POSTING_URL
        return httpx.Response(200, content=head_canonical(canonical))

    result = run(store, unverified_pages)
    assert result['unavailable'] == 1 and result['merged'] == 0
    assert len(store.search()['jobs']) == 3
