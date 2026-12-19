import time

import pytest

from jobs_radar.identity import identity
from jobs_radar.store import Store


def observation(source="simplify", h1b=None, company="Test Employer", url="https://jobs.lever.co/acme/11111111-2222-3333-4444-555555555555"):
    return {"source": source, "source_id": "source1", "apply_url": url, "title": "Software Engineer", "company": company,
            "locations": ["San Francisco, CA"], "h1b": h1b, "kind": "newgrad", "posted_at": time.time(), "active": True, "visible": True}


@pytest.fixture
def store(tmp_path):
    s = Store(tmp_path / "jobs.sqlite")
    s.ingest("simplify:newgrad", [observation()], "test")
    return s


def jid(store):
    return store.search()["jobs"][0]["id"]


def test_identity_tenant_and_query():
    assert identity("https://boards.greenhouse.io/acme/jobs/123?utm_campaign=x") == identity("https://job-boards.greenhouse.io/acme/jobs/123")
    assert identity("https://job-boards.greenhouse.io/other/jobs/123") != identity("https://job-boards.greenhouse.io/acme/jobs/123")
    assert identity("https://example.org/job?jobId=1") != identity("https://example.org/job?jobId=2")
    assert identity("https://example.org/job?gh_jid=1") != identity("https://example.org/job?gh_jid=2")


def test_reingest_stable_sources_and_separate_filter_evaluation(store):
    first = jid(store)
    store.ingest("simplify:newgrad", [observation()], "test2")
    store.ingest("jobright:newgrad:us:swe", [observation("jobright", "No")], "test2")
    result = store.search()["jobs"]
    assert len(result) == 1 and result[0]["id"] == first
    assert len(result[0]["all_sources"]) == 2
    assert result[0]["matched_sources"] == ["simplify:newgrad"]
    assert len(store.search()["jobs"][0]["matched_sources"]) == 1


def test_titles_do_not_merge(store):
    store.ingest("speedyapply:AI:newgrad", [observation(url="https://example.org/job?jobId=second")], "run")
    assert len(store.search()["jobs"]) == 2


def test_bounded_pagination_keeps_all_matched_sources(store):
    store.ingest("speedyapply:SWE:newgrad", [observation("speedyapply")], "shared")
    store.ingest("speedyapply:AI:newgrad", [observation(url="https://example.com/another")], "another")
    first = store.search(limit=1)
    second = store.search(limit=1, cursor=first["next_cursor"])
    assert len(first['jobs']) == len(second['jobs']) == 1 and second['next_cursor'] is None
    assert first['jobs'][0]['id'] != second['jobs'][0]['id']
    shared = next(j for j in first['jobs'] + second['jobs'] if len(j['matched_sources']) == 2)
    assert shared['matched_sources'] == ['simplify:newgrad', 'speedyapply:SWE:newgrad']


def test_failure_preserves_data_and_stale_health(store):
    store.source_error("simplify:newgrad", "schema changed", "failed")
    assert len(store.search()["jobs"]) == 1
    assert store.health()["sources"][0]["stale"]
    with pytest.raises(ValueError):
        store.ingest("simplify:newgrad", [], "failed")
    assert len(store.search()["jobs"]) == 1






def test_backup_restore(store, tmp_path):
    with pytest.raises(ValueError, match="differ"):
        store.backup(store.path)
    target = tmp_path / "restored.sqlite"
    store.backup(target)
    restored = Store(target)
    assert restored.search()["jobs"] == store.search()["jobs"]


def test_snapshot_retention_preserves_current_payload(store):
    with store.connect(True) as c:
        c.execute("UPDATE snapshots SET observed_at=0")
        c.execute("INSERT INTO snapshots SELECT stream,source_id,'obsolete',0,'{}' FROM observations")
    assert store.prune_snapshots() == 1
    with store.connect() as c:
        assert c.execute("SELECT count(*) FROM snapshots").fetchone()[0] == 1


def test_avature_receipt_matches_detail_and_legacy_exact_keys(tmp_path):
    from jobs_radar.job_match import job_key, resolve
    from jobs_radar.verified_postings import equivalent_keys
    import json
    path=tmp_path/'avature.sqlite'
    host='careers.mantech.com'
    prefix='/en_US/careers/'
    url='https://'+host+prefix
    detail=url+'JobDetail/Example/123'
    register=url+'Register?jobId=123'
    canonical=job_key(detail)
    assert canonical==job_key(register)==job_key(url+'JobDetail/123')
    assert canonical!=job_key(url+'Register?jobId=456')
    assert json.loads(job_key(url+'Search?jobId=123'))[1]=='exact'
    s=Store(path)
    s.ingest('simplify:newgrad',[observation(url=detail)],'test')
    legacy=json.dumps([host,'exact',prefix+'JobDetail/Example/123','',''],separators=(',',':'))
    with s.connect(True) as c:
        job,=c.execute('select id from jobs').fetchone()
        c.execute('UPDATE jobs SET job_key=?',(legacy,))
        c.execute('UPDATE applications SET job_key=?',(legacy,))
        c.execute("DELETE FROM schema_migrations WHERE name='mantech-avature-urls-v1'")
    s=Store(path)
    with s.connect() as c:
        assert resolve(c,register)[0]==[job]
        assert legacy in equivalent_keys(canonical,c)

    from jobs_radar.extension_sync import ExtensionSync, EXTENSION_ID
    from test_application_model_v2 import receipt
    import uuid
    sync=ExtensionSync(s)
    device=str(uuid.uuid4())
    sync.pair(device,EXTENSION_ID)
    sync.receive(device,{**receipt('ats_confirmation'),'job_url':url+'JobDetail/123'})
    with s.connect() as c:
        assert [(r['job_id'],r['status']) for r in c.execute('select * from applications')]==[(job,'submitted')]


@pytest.mark.parametrize('order', [('old', 'live'), ('live', 'old')])
@pytest.mark.parametrize('field,filters', [
    ('title', {'text': 'needle'}), ('locations', {'location': 'needle'}),
    ('category', {'categories': ['needle']}), ('visible', {}),
])
def test_search_projects_a_matching_observation_even_in_one_stream(tmp_path, order, field, filters):
    store = Store(tmp_path / 'observations.sqlite')
    def source(key, job):
        live = key == 'live'
        value = (['Needle'] if live else ['Elsewhere']) if field == 'locations' else (
            live if field == 'visible' else 'needle' if live else 'other')
        return {**observation(url=f'https://example.org/{job}', company=key), 'source_id': f'{job}-{key}',
                field: value}
    entries = [source(key, job) for job in range(3) for key in order]
    store.ingest('simplify:newgrad', entries, 'seed')
    expected = sorted(job['id'] for job in store.search(limit=100, **filters)['jobs'])
    assert len(expected) == 3
    for size in (1, 2, 3, 4):
        seen = []
        cursor = None
        while True:
            page = store.search(limit=size, cursor=cursor, **filters)
            for job in page['jobs']:
                assert job['company'] == 'live'
                assert job['matched_sources'] == ['simplify:newgrad']
                assert {s['company'] for s in job['all_sources']} == {'live', 'old'}
                seen.append(job['id'])
            cursor = page['next_cursor']
            if cursor is None: break
            assert cursor == seen[-1] and len(seen) < len(expected)
        assert seen == expected


def test_a_link_to_a_company_job_board_keeps_the_rest_of_its_snapshot(tmp_path):
    s = Store(tmp_path / 'board-link.sqlite')
    board = {**observation(url='https://www.comeet.com/jobs/example/E5.002'), 'source_id': 'board-only'}
    for _ in range(2):
        s.ingest('speedyapply:SWE:internship', [observation(), board], 'test')
        with s.connect() as c:
            jobs = {r['identity']: r['id'] for r in c.execute('SELECT identity,id FROM jobs')}
    assert len(jobs) == 2 and 'simplify:board-only' in jobs


def test_repeat_collection_only_rescreens_affected_jobs(tmp_path, monkeypatch):
    from jobs_radar import screening, application_records
    from jobs_radar.screening_policy import POLICY
    s = Store(tmp_path / "scoped.sqlite")
    stream = "simplify:newgrad"
    a = observation()
    b = dict(observation(url="https://example.org/other"), source_id="second")
    calls = []
    for module, name in [(screening, "screen_titles"), (application_records, "reconcile")]:
        original = getattr(module, name)
        def spy(connection, selected, *args, fn=original, **kwargs):
            calls.append((fn.__name__, len(selected)))
            return fn(connection, selected, *args, **kwargs)
        monkeypatch.setattr(module, name, spy)
    changed = dict(b, title="New title")
    for index, (rows, count) in enumerate([([a,b],2), ([a,b],0), ([a,changed],1), ([a],1), ([a,changed],1)]):
        calls.clear()
        s.ingest(stream, rows, str(index), scoped_only=True)
        assert calls == ([("screen_titles", count), ("reconcile", count)] if count else []), index
    with s.connect(True) as c:
        c.execute("UPDATE source_screening SET policy=?", (str(POLICY) + "-old",))
    calls.clear()
    s.ingest(stream, [a,changed], "new-policy", scoped_only=True)
    assert calls[0] == ("screen_titles", 2)
