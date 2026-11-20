"""Ashby publishes one posting under its company slug and its organization ID."""
import uuid

import pytest

from jobs_radar import ashby_identity, cross_platform_identity
from jobs_radar.application_records import ApplicationRecords
from jobs_radar.board import Board
from jobs_radar.extension_sync import EXTENSION_ID, ExtensionSync
from jobs_radar.job_match import job_key
from jobs_radar.store import Store
from test_application_model_v2 import receipt
from test_store import observation


POSTING = '66666666-7777-4888-9999-aaaaaaaaaaaa'
SLUG = f'https://jobs.ashbyhq.com/fixture/{POSTING}'
ORG = f'https://jobs.ashbyhq.com/00000000-1111-4222-8333-444444444444/{POSTING}'
OTHER = 'https://jobs.ashbyhq.com/fixture/77777777-7777-4888-9999-aaaaaaaaaaaa'
LEVER = 'https://jobs.lever.co/fixture/11111111-2222-3333-4444-555555555555'


def submitted(store, url, stream='simplify:newgrad'):
    store.ingest(stream, [observation(url=url)], 'first')
    sync, device = ExtensionSync(store), str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    sync.receive(device, {**receipt('ats_confirmation'), 'job_url': url})
    return next(a for a in ApplicationRecords(store).list()['applications'] if a['jobLink'].startswith(url))


def row(url, source='fixture-row'):
    return {**observation(url=url + '/application?utm_source=fixture'), 'source_id': source}


def test_a_listed_slug_variant_inherits_the_organization_path_submission(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    original = submitted(store, ORG)
    store.ingest('vanshb03:newgrad', [row(SLUG)], 'mirror')
    assert not Board(store).list(status='unsubmitted')['jobs']
    for url in (SLUG, ORG + '/application'):
        resolved = ExtensionSync(store).resolve({'url': url})
        assert resolved['state'] == 'matched' and resolved['job_id'] == original['job_id']
        assert resolved['application']['id'] == original['id'] and not resolved['queue']['allowed']
        assert set(resolved['identity_job_keys']) == {job_key(SLUG), job_key(ORG)}


def test_variants_listed_before_the_rule_are_reconciled_on_start(tmp_path, monkeypatch):
    monkeypatch.setattr(ashby_identity, 'link_rows', lambda c, rows: None)
    store = Store(tmp_path / 'jobs.sqlite')
    original = submitted(store, ORG)
    store.ingest('vanshb03:newgrad', [row(SLUG)], 'mirror')
    assert [r['apply_url'] for r in Board(store).list(status='unsubmitted')['jobs']] == [SLUG + '/application?utm_source=fixture']
    monkeypatch.undo()
    store = Store(store.path)
    assert not Board(store).list(status='unsubmitted')['jobs']
    assert ExtensionSync(store).resolve({'url': SLUG})['job_id'] == original['job_id']


def test_an_unlisted_page_variant_resolves_to_the_listed_posting(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    store.ingest('vanshb03:newgrad', [row(SLUG)], 'listed')
    listed = Board(store).list()['jobs'][0]['id']
    resolved = ExtensionSync(store).resolve({'url': ORG + '/application'})
    assert resolved['state'] == 'matched' and resolved['job_id'] == listed
    assert resolved['queue']['allowed']
    assert ExtensionSync(store).resolve({'url': OTHER})['state'] == 'unmatched'
    assert len(Board(store).list()['jobs']) == 1


def test_variants_discovered_together_share_one_job_on_first_ingestion(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    store.ingest('vanshb03:newgrad', [row(ORG, 'org'), row(SLUG, 'slug')], 'listed')
    jobs = Board(store).list()['jobs']
    assert len(jobs) == 1
    for url in (SLUG, ORG):
        assert ExtensionSync(store).resolve({'url': url})['job_id'] == jobs[0]['id']


def test_receipt_arriving_before_page_resolution_records_the_listed_job(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    store.ingest('vanshb03:newgrad', [row(SLUG)], 'listed')
    listed = Board(store).list()['jobs'][0]['id']
    sync, device = ExtensionSync(store), str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    event = {**receipt('ats_confirmation'), 'job_url': ORG + '/application', 'website_job_id': listed}
    result = sync.receive(device, event)
    assert result['job_id'] == listed
    assert sync.receive(device, event) == result
    assert not Board(store).list(status='unsubmitted')['jobs']
    assert len(ApplicationRecords(store).list()['applications']) == 1


def test_external_application_is_found_under_the_other_path_before_and_after_ingestion(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    sync, device = ExtensionSync(store), str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    event = {**receipt('ats_confirmation'), 'job_url': ORG}
    sync.receive(device, event)
    original, = ApplicationRecords(store).list()['applications']
    assert original['job_id'].startswith('external:')
    resolved = sync.resolve({'url': SLUG})
    assert resolved['state'] == 'unmatched'
    assert resolved['application']['id'] == original['id']
    store.ingest('vanshb03:newgrad', [row(SLUG)], 'listed')
    assert not Board(store).list(status='unsubmitted')['jobs']
    resolved = sync.resolve({'url': SLUG})
    assert resolved['state'] == 'matched' and not resolved['queue']['allowed']
    assert resolved['application']['id'] == original['id']


def test_a_later_receipt_on_the_other_path_updates_the_same_external_record(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    sync, device = ExtensionSync(store), str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    first = sync.receive(device, {**receipt(), 'job_url': SLUG})
    confirmed = sync.receive(device, {**receipt('ats_confirmation'), 'job_url': ORG})
    assert confirmed['job_id'] == first['job_id']
    original, = ApplicationRecords(store).list()['applications']
    assert original['submission']['confirmed_at'] is not None


@pytest.mark.parametrize(('listed', 'foreign'), [
    (SLUG, SLUG.replace('/fixture/', '/other/')),
    (ORG, ORG.replace('/00000000-1111-4222-8333-444444444444/', '/00000000-1111-4222-8333-555555555555/')),
])
def test_posting_id_alone_never_connects_two_slugs_or_two_organizations(tmp_path, listed, foreign):
    store = Store(tmp_path / 'jobs.sqlite')
    original = submitted(store, listed)
    sync = ExtensionSync(store)
    assert sync.resolve({'url': foreign, 'website_job_id': original['job_id']}) == {
        'state': 'unmatched', 'application': None,
    }
    with store.connect() as c:
        assert not c.execute('SELECT 1 FROM official_posting_aliases').fetchone()


def test_an_established_slug_and_organization_pair_cannot_admit_another_company(tmp_path):
    store = Store(tmp_path / 'jobs.sqlite')
    original = submitted(store, ORG)
    sync = ExtensionSync(store)
    assert sync.resolve({'url': SLUG})['job_id'] == original['job_id']
    foreign = SLUG.replace('/fixture/', '/other/')
    assert sync.resolve({'url': foreign}) == {'state': 'unmatched', 'application': None}


def test_a_variant_joins_the_reviewed_lever_original(tmp_path, monkeypatch):
    monkeypatch.setattr(cross_platform_identity, 'REVIEWED', ((ORG, LEVER, ('public-a', 'public-b')),))
    store = Store(tmp_path / 'jobs.sqlite')
    original = submitted(store, LEVER)
    store.ingest('vanshb03:newgrad', [row(ORG, 'org')], 'mirror')
    store.ingest('vanshb03:internship', [row(SLUG, 'slug')], 'slug')
    assert not Board(store).list(status='unsubmitted')['jobs']
    resolved = ExtensionSync(store).resolve({'url': SLUG})
    assert resolved['job_id'] == original['job_id'] and not resolved['queue']['allowed']
    assert set(resolved['identity_job_keys']) == {job_key(LEVER), job_key(ORG), job_key(SLUG)}


def test_two_independent_applications_stay_separate(tmp_path, monkeypatch):
    # Recorded separately before this rule existed.
    monkeypatch.setattr(ashby_identity, 'plan', lambda c, raw, **kwargs: None)
    store = Store(tmp_path / 'jobs.sqlite')
    first = submitted(store, ORG)
    second = submitted(store, SLUG, 'vanshb03:newgrad')
    assert first['id'] != second['id']
    monkeypatch.undo()
    store = Store(store.path)
    assert ExtensionSync(store).resolve({'url': ORG})['application']['id'] == first['id']
    assert ExtensionSync(store).resolve({'url': SLUG})['application']['id'] == second['id']
    with store.connect() as c:
        assert not c.execute('SELECT 1 FROM official_posting_aliases').fetchone()
