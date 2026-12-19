import uuid

import pytest

from jobs_radar import posting_migrations, verified_postings
from jobs_radar.application_records import ApplicationRecords
from jobs_radar.board import Board
from jobs_radar.extension_sync import EXTENSION_ID, ExtensionSync
from jobs_radar.job_match import job_key, posting_key
from jobs_radar.store import Store
from test_application_model_v2 import receipt
from test_store import observation


CLOUD = 'https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_45001/job/123456'
LEGACY = 'https://careers.oracle.com/jobs/#en/sites/jobsearch/job/123456'
DIRECT = 'https://careers.oracle.com/en/sites/jobsearch/job/123456'
SPEEDY = 'speedyapply:SWE:newgrad'
SPEEDY_ROW = observation('speedyapply', company='Oracle', url=LEGACY)


def test_deployed_oracle_alias_consolidates_the_pending_source_without_changing_the_receipt(tmp_path, monkeypatch):
    path = tmp_path / 'jobs.sqlite'
    with monkeypatch.context() as old:
        old.setattr(posting_migrations, 'migrate_oracle', lambda c: None)
        old.setattr(verified_postings, 'oracle_key', lambda key: None)
        store = Store(path)
        store.ingest('simplify:newgrad', [observation(company='Oracle', url=CLOUD)], 'simplify')
        store.ingest(SPEEDY, [SPEEDY_ROW], 'speedy')
        sync, device = ExtensionSync(store), str(uuid.uuid4())
        sync.pair(device, EXTENSION_ID)
        for proof in ['submit_attempt', 'ats_confirmation']:
            sync.receive(device, {**receipt(proof), 'job_url': CLOUD})
        original, = ApplicationRecords(store).list()['applications']
        pending, = Board(store).list(status='unsubmitted')['jobs']
        evidence = store.get_jobs([original['job_id']])[0]['evidence']

    for run in ['upgrade', 'restart']:
        store = Store(path)
        assert not Board(store).list(status='unsubmitted')['jobs']
        job, = store.get_jobs([pending['id'], original['job_id']])
        assert job['id'] == original['job_id']
        assert job['evidence'] == evidence
        assert {row['apply_url'] for row in job['all_sources']} == {CLOUD, LEGACY}
        for url in [LEGACY, DIRECT + '/apply/section/1', CLOUD]:
            resolved = ExtensionSync(store).resolve({'url': url})
            assert resolved['application']['id'] == original['id']
            assert resolved['application']['confirmed']
            assert not resolved['queue']['allowed']
            assert {job_key(LEGACY), job_key(CLOUD)} <= set(resolved['identity_job_keys'])
        current, = ApplicationRecords(store).list()['applications']
        assert {k: v for k, v in current.items() if k != 'job'} == {
            k: v for k, v in original.items() if k != 'job'}
        store.ingest(SPEEDY, [SPEEDY_ROW], run)
        assert not Board(store).list(status='unsubmitted')['jobs']


@pytest.mark.parametrize('url', [
    DIRECT,
    DIRECT + '/apply/section/1',
    DIRECT.replace('/en/', '/pt-BR/'),
    LEGACY,
    LEGACY.replace('#en', '#/en'),
])
def test_oracle_only_links_the_verified_portal_and_requisition(url):
    assert posting_key(url) == posting_key(CLOUD)
    for different in [
        url.replace('/123456', '/123457'),
        url.replace('/jobsearch/', '/other-site/'),
        url.replace('careers.oracle.com', 'example.test'),
        CLOUD.replace('eeho.fa.us2', 'fixture.fa.us2'),
        DIRECT.replace('/job/', '/jobs/'),
    ]:
        assert posting_key(different) != posting_key(CLOUD)
