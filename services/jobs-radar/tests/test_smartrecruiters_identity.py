import httpx
from jobs_radar.store import Store
from jobs_radar.smartrecruiters_identity import ensure
from jobs_radar.job_match import job_key, posting_key
from jobs_radar.extension_sync import ExtensionSync
from test_store import observation

NUMERIC = '100000001234'
UUID = '12345678-abcd-4321-abcd-123456789abc'
URL = f'https://jobs.smartrecruiters.com/Example/{NUMERIC}-software-intern'
FORM = f'https://jobs.smartrecruiters.com/oneclick-ui/company/Example/publication/{UUID}'


def test_official_id_uuid_pair_resolves_profile_kind_and_submission_identity(tmp_path):
    store = Store(tmp_path/'jobs.sqlite')
    store.ingest('test', [observation(url=URL) | {'title':'Software Engineer Intern','kind':'newgrad'}], 'test')
    with httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, json={'id':NUMERIC,'uuid':UUID,'company':{'identifier':'Example'}}))) as client:
        ensure(store, FORM, client)
    result = ExtensionSync(store).resolve({'url':FORM})
    assert result['state'] == 'matched' and result['kinds'] == ['intern']
    assert set(result['identity_job_keys']) == {job_key(URL), job_key(FORM)}
    with store.connect() as c:
        assert posting_key(FORM,c) == posting_key(URL,c)


def test_other_tenant_unrelated_response_redirect_and_offline_never_establish_identity(tmp_path):
    store = Store(tmp_path/'jobs.sqlite')
    bodies = [(200, {'id':NUMERIC,'uuid':UUID,'company':{'identifier':'Other'}}), (302, {}), (404, {})]
    for status, body in bodies:
        with httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(status, json=body))) as client:
            ensure(store, FORM, client)
    with store.connect() as c:
        assert posting_key(FORM,c) != posting_key(URL,c)
        assert c.execute('SELECT count(*) FROM official_posting_aliases').fetchone()[0] == 0
