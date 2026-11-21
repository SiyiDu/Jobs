"""Dover only joins source links after reading the public job and employer."""
import asyncio
import uuid

import httpx
import pytest

from jobs_radar.application_records import ApplicationRecords
from jobs_radar.board import Board
from jobs_radar.board_query import schedule
from jobs_radar.dover_identity import ENDPOINT
from jobs_radar.extension_sync import EXTENSION_ID, ExtensionSync
from jobs_radar.job_match import job_key, posting_key
from jobs_radar.public_posting_identity import refresh, target
from jobs_radar.store import Store
from test_application_model_v2 import receipt
from test_store import observation


POSTING = '88888888-7777-4888-aaaa-bbbbbbbbbbbb'
CLIENT = '44444444-5555-4666-8888-999999999999'
BRANDED = f'https://jobs.dover.com/fixture/{POSTING}'
GENERIC = f'https://jobs.dover.com/job/{POSTING}'
LEGACY = f'https://app.dover.io/apply/job/{POSTING}/'
FOREIGN = BRANDED.replace('/fixture/', '/other/')


def add(store, *urls):
    store.ingest('simplify:newgrad', [
        {**observation(url=url), 'source_id': url, 'company': 'Other' if url == FOREIGN else 'Fixture'}
        for url in urls
    ], 'synthetic')


def event(store, url, proof='submit_attempt', **values):
    sync, device = ExtensionSync(store), str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    return sync.receive(device, {**receipt(proof, **values), 'job_url': url})


def verify(store, status=200, *, force=False, **fields):
    data = dict(id=POSTING, client_id=CLIENT, client_name='Fixture', client_domain='fixture.test',
                title='Software Engineer', active=True, is_private=False)
    data.update(fields)

    def response(request):
        assert request.method == 'GET' and str(request.url) == ENDPOINT + POSTING
        assert request.headers['accept'] == 'application/json'
        return httpx.Response(status, json=data)

    async def check():
        async with httpx.AsyncClient(transport=httpx.MockTransport(response)) as client:
            return await refresh(store, client, force=force, urls=[BRANDED, GENERIC, LEGACY] if force else None)

    return asyncio.run(check())


def lookup(store, url, **values):
    return ExtensionSync(store).resolve({'url': url, **values})


def unsubmitted(store):
    return Board(store).list(status='unsubmitted')['jobs']


@pytest.mark.parametrize('recorded,listed', [(GENERIC, BRANDED), (GENERIC, LEGACY), (BRANDED, LEGACY), (LEGACY, BRANDED)])
@pytest.mark.parametrize('proof', ['submit_attempt', 'ats_confirmation'])
def test_late_listing_keeps_the_original_application_and_receipt(tmp_path, recorded, listed, proof):
    store = Store(tmp_path / 'jobs.sqlite')
    original = event(store, recorded, proof)
    assert original['job_id'].startswith('external:')
    add(store, listed)
    pending = lookup(store, listed)
    assert not pending['queue']['allowed']
    assert pending['application']['submitted'] and not pending['application']['confirmed']
    assert pending['application']['id'] is None and pending['application']['attempted_at'] is None
    assert not unsubmitted(store)
    assert not store.search(statuses=['not_started'])['jobs']
    assert not schedule(store, kind='newgrad', tiers=None, status='unsubmitted', limit=10, cursor=None)['jobs']
    assert verify(store)['verified'] == 1
    for url in (BRANDED, GENERIC, LEGACY):
        row = lookup(store, url)
        assert row['job_id'] == lookup(store, listed)['job_id']
        assert row['application']['id'] == original['application_id']
        assert row['application']['confirmed'] == (proof == 'ats_confirmation')
        assert set(row['identity_job_keys']) >= {job_key(u) for u in (BRANDED, GENERIC, LEGACY)}
    record, = ApplicationRecords(store).list()['applications']
    assert record['id'] == original['application_id'] and not record['job_id'].startswith('external:')
    assert not unsubmitted(store)


def test_reopened_old_database_keeps_the_attempt_when_existing_sources_join(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, LEGACY, BRANDED)
    original = event(store, GENERIC)
    store = Store(store.path)
    assert not unsubmitted(store)
    result = verify(store)
    assert result['verified'] == 1 and result['merged'] == 1
    record, = ApplicationRecords(store).list()['applications']
    assert record['id'] == original['application_id']
    assert record['submission']['attempted_at'] and record['submission']['confirmed_at'] is None
    assert len(store.search()['jobs']) == 1


@pytest.mark.parametrize('first,second', [(BRANDED, FOREIGN), (FOREIGN, BRANDED)])
def test_verified_employer_wins_regardless_of_brand_arrival_order(tmp_path, first, second):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, first)
    assert lookup(store, GENERIC)['state'] == 'unmatched'
    assert verify(store)['verified'] == 1
    verified = event(store, GENERIC, 'ats_confirmation')
    add(store, first, second)
    official = lookup(store, BRANDED)
    assert official['application']['id'] == verified['application_id']
    assert official['application']['confirmed']
    wrong = lookup(store, FOREIGN, website_job_id=official['job_id'])
    assert wrong['job_id'] != official['job_id'] and not wrong['queue']['allowed']
    assert job_key(FOREIGN) not in official['identity_job_keys']
    unrelated = event(store, FOREIGN, 'ats_confirmation')
    assert unrelated['application_id'] != verified['application_id']
    assert unrelated['state'] == 'submitted_unconfirmed'
    assert not lookup(store, FOREIGN)['application']['confirmed']
    changed, = store.get_jobs([wrong['job_id']])
    assert [item['type'] for item in changed['evidence']] == ['dover_identity_unresolved']


def test_both_brands_hold_an_unverified_generic_attempt_without_attributing_it(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, BRANDED, FOREIGN)
    attempt = event(store, GENERIC)
    assert attempt['job_id'].startswith('external:') and attempt['state'] == 'submitted_unconfirmed'
    assert not lookup(store, BRANDED)['queue']['allowed']
    assert not lookup(store, FOREIGN)['queue']['allowed']
    assert not unsubmitted(store)
    assert verify(store, 503)['unavailable'] == 1
    assert not unsubmitted(store)
    record, = ApplicationRecords(store).list()['applications']
    assert record['id'] == attempt['application_id'] and record['submission']['confirmed_at'] is None


@pytest.mark.parametrize('invalid', [dict(id=CLIENT), dict(client_id='not-uuid'), dict(is_private=True)])
def test_no_alias_for_wrong_or_private_public_payload(tmp_path, invalid):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, BRANDED, LEGACY)
    assert verify(store, **invalid)['unavailable'] == 1
    with store.connect() as c:
        assert posting_key(BRANDED, c) == job_key(BRANDED)
        assert posting_key(LEGACY, c) == job_key(LEGACY)


def test_missing_domain_does_not_guess_from_the_company_label(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, BRANDED, LEGACY)
    assert verify(store, client_domain=None)['verified'] == 1
    legacy = lookup(store, LEGACY)
    assert legacy['job_id'] == lookup(store, GENERIC)['job_id']
    assert job_key(BRANDED) not in legacy['identity_job_keys']
    assert not lookup(store, BRANDED)['queue']['allowed']


def test_changed_public_employer_does_not_reassign_or_confirm_an_attempt(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    add(store, BRANDED)
    assert verify(store)['verified'] == 1
    with store.connect() as c:
        old_key = posting_key(GENERIC, c)
    assert verify(store, force=True, client_id=POSTING, client_domain='other.test')['conflicts'] == 1
    assert verify(store, 503, force=True)['unavailable'] == 1
    with store.connect() as c:
        assert posting_key(GENERIC, c) == old_key
        assert posting_key(FOREIGN, c) == job_key(FOREIGN)
    held = event(store, GENERIC, 'ats_confirmation')
    assert held['state'] == 'held' and held['job_id'] is None
    assert held['reason'] == 'dover_identity_conflict' and not held['retryable']
    assert ApplicationRecords(store).list()['applications'] == []
    pending = lookup(store, BRANDED)
    assert not pending['queue']['allowed'] and pending['application']['submitted']
    assert not pending['application']['confirmed']
    assert not unsubmitted(store)


def test_two_historical_attempts_stay_separate_when_posting_links_are_verified(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    attempts = [event(store, url) for url in (BRANDED, GENERIC)]
    assert attempts[0]['application_id'] != attempts[1]['application_id']
    add(store, LEGACY)
    assert verify(store)['verified'] == 1
    assert not lookup(store, LEGACY)['queue']['allowed']
    assert event(store, LEGACY, 'ats_confirmation')['state'] == 'held'
    records = ApplicationRecords(store).list()['applications']
    assert {r['id'] for r in records} == {a['application_id'] for a in attempts}
    assert all(r['submission']['confirmed_at'] is None for r in records)


@pytest.mark.parametrize('url', [LEGACY+'?redirect=other', GENERIC+'#hidden', BRANDED.replace('.com/', '.com:444/'),
    BRANDED.replace('.com/', '.com.example/'), BRANDED.replace('https://', 'https://user@')])
def test_other_urls_are_not_public_check_targets(url):
    assert target(url) is None
