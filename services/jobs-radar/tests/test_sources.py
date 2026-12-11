import asyncio
import time

import httpx
import pytest

from jobs_radar import sources
from jobs_radar.sources import STREAMS, fetch_stream, configured_streams, speedy_rows, simplify_rows
from jobs_radar.store import Store
from test_store import observation


def test_eight_streams_and_cohort_configuration(monkeypatch):
    assert len(STREAMS) == len({s.id for s in STREAMS}) == 8
    streams = configured_streams(2028)
    assert next(s for s in streams if s.id == 'simplify:internship').repository == 'SimplifyJobs/Summer2028-Internships'
    assert next(s for s in streams if s.id == 'vanshb03:newgrad').repository == 'vanshb03/New-Grad-2028'
    assert next(s for s in streams if s.id == 'vanshb03:internship').url.endswith(
        'vanshb03/Summer2028-Internships/dev/.github/scripts/listings.json')
    assert all('2028-' in s.repository for s in streams if s.source == 'speedyapply')
    monkeypatch.setenv('JOBS_COHORT', '2030')
    assert '2030' in configured_streams()[1].repository
    with pytest.raises(ValueError):
        configured_streams(99)


def test_speedy_optional_salary_and_repository_section_independent():
    content = '''## Quant
| Company | Position | Location | Salary | Application | Posting Age |
| --- | --- | --- | --- | --- | --- |
| <a href="https://acme.com"><strong>Acme</strong></a> | ML Engineer | CA | $120k/yr | <a href="https://jobs.example.com/123">Apply</a> | 0d |
## Other
| Company | Position | Location | Application | Posting Age |
| --- | --- | --- | --- | --- |
| Acme | SWE | CA +4 | <a href="https://jobs.example.com/456">Apply</a> | 2d |
'''
    rows = speedy_rows(next(s for s in STREAMS if s.id == "speedyapply:AI:newgrad"), content, 1788900000)
    assert rows[0]["category"] == "Quant" and rows[0]["section"] == "Quant"
    assert rows[0]["source_category"] == "AI"
    assert rows[1]["salary"] is None and rows[1]["apply_url"].endswith("456")
    assert rows[0]["time_precision"] == "approximate_day"
    with pytest.raises(ValueError, match="column drift"):
        speedy_rows(next(s for s in STREAMS if s.id == "speedyapply:AI:newgrad"), content.replace("| Acme | SWE |", "| extra | Acme | SWE |"))


def test_rate_limit_retries_and_failure_retains_snapshot(tmp_path, monkeypatch):
    calls = []
    async def no_sleep(_):
        pass
    monkeypatch.setattr(sources.asyncio, "sleep", no_sleep)
    def handler(request):
        calls.append(request)
        return httpx.Response(429, headers={"Retry-After": "0"}) if len(calls) < 3 else httpx.Response(200, text="done")
    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            response = await sources.request(client, "GET", STREAMS[0].url)
            assert response.text == "done" and len(calls) == 3
    asyncio.run(run())
    store = Store(tmp_path / "jobs.sqlite")
    store.ingest("simplify:newgrad", [observation()], "initial")
    broken = {**observation(), "source_id": "two", "apply_url": "file:///etc/passwd"}
    with pytest.raises(ValueError):
        store.ingest("simplify:newgrad", [observation(), broken], "bad")
    assert len(store.search()["jobs"]) == 1


def test_approximate_age_does_not_reset_first_seen(tmp_path):
    store = Store(tmp_path / "jobs.sqlite")
    row = {**observation(), "posted_at": observation()["posted_at"]-86400, "time_precision": "approximate_day"}
    store.ingest("simplify:newgrad", [row], "initial")
    first = store.search()["jobs"][0]
    store.ingest("simplify:newgrad", [{**row, "posted_at": row["posted_at"]+8000}], "later")
    latest = store.search()["jobs"][0]
    assert latest["first_seen"] == first["first_seen"] and latest["posted_at"] == row["posted_at"]


def simplify_fixture_rows(now=None):
    now = time.time() if now is None else now
    return [{"id": key, "company_name": "Employer", "title": 'New Grad Software Engineer',
             "url": 'https://example.com/' + key, "locations": ["CA"],
             "active": True, "is_visible": True, "category": category,
             "date_posted": now - 86400, "source": "Simplify", "terms": ["Summer 2027"]}
            for key, category in [('software', 'Software'), ('data', 'AI/ML/Data'), ('quant', 'Quant')]]


@pytest.mark.parametrize('kind', ['newgrad', 'internship'])
def test_simplify_fetch_uses_only_json_and_accepts_closed_or_new_roles(kind):
    stream = next(s for s in STREAMS if s.id == 'simplify:' + kind)
    rows = simplify_fixture_rows()
    rows[0]['active'] = False  # Old README could still list this closed role.
    rows.append({**rows[1], 'id': 'new-role', 'url': 'https://example.com/new-role'})
    requests = []
    def handler(request):
        requests.append(request)
        # Neither a broken/absent README nor the GitHub commits API is needed.
        assert str(request.url) == stream.url
        return httpx.Response(200, json=rows)
    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await fetch_stream(client, stream)
    result = asyncio.run(run())
    assert {row['source_id'] for row in result} == {'data', 'quant', 'new-role'}
    assert len(requests) == 1
    assert all(row['collection_scope'] == 'json-three-tracks-v2' for row in result)


@pytest.mark.parametrize('category,expected', [
    ('Software Engineering', 'Software'), (' software ', 'Software'),
    ('Data Science, AI & Machine Learning', 'AI/ML/Data'), ('AI/ML/Data', 'AI/ML/Data'),
    ('Quantitative Finance', 'Quant'), ('Quant', 'Quant'),
    ('Hardware', None), ('Product Management', None), ('Other', None), ('Unrecognized', None)])
def test_simplify_categories_are_structured_and_normalized(category, expected):
    stream = next(s for s in STREAMS if s.id == 'simplify:internship')
    row = {**simplify_fixture_rows()[0], 'category': category}
    result = simplify_rows(stream, [row])
    assert [r['category'] for r in result] == ([] if expected is None else [expected])
    if result:
        assert result[0]['source_category'] == category


@pytest.mark.parametrize('change', [
    {'active': False}, {'is_visible': False}, {'terms': ['Summer 2026']},
    {'terms': ['Summer 2028']}, {'terms': ['Winter 2027', 'Spring 2027']},
    {'terms': ['N/A']}, {'terms': ['Summer 20270']},
    {'company_url': 'https://simplify.jobs/c/Jerry'}])
def test_simplify_internship_scope_exclusions(change):
    stream = next(s for s in STREAMS if s.id == 'simplify:internship')
    assert simplify_rows(stream, [{**simplify_fixture_rows()[0], **change}]) == []


def test_simplify_cohort_and_source_age_boundaries():
    now = 1790636503
    stream = next(s for s in configured_streams(2028) if s.id == 'simplify:internship')
    row = simplify_fixture_rows(now)[0]
    # Configured cohort, not a hard-coded year; future season posts start May 2027.
    now_2027 = now + 365 * 86400
    row.update(terms=['Spring 2028', 'Summer 2028'], date_posted=now_2027 - 59 * 86400)
    assert len(simplify_rows(stream, [row], observed_at=now_2027)) == 1
    row['date_posted'] = now_2027 - 60 * 86400
    assert simplify_rows(stream, [row], observed_at=now_2027) == []
    row['date_posted'] = now_2027 + 1
    assert simplify_rows(stream, [row], observed_at=now_2027) == []
    row['date_posted'] = 1777618800  # May 1, 2026 source cutoff is exclusive.
    stream = next(s for s in configured_streams(2027) if s.id == 'simplify:internship')
    row['terms'] = ['Summer 2027']
    assert simplify_rows(stream, [row], observed_at=1777618801) == []


@pytest.mark.parametrize('title,accepted', [
    ('New Grad Software Engineer', True), ('Software Engineer I', True),
    ('Entry Level Data Scientist', True), ('Junior Quantitative Researcher', True),
    ('Senior Software Engineer', False), ('Staff Machine Learning Engineer', False),
    ('New Grad Sales Representative', False)])
def test_simplify_newgrad_preserves_entry_level_gate(title, accepted):
    stream = next(s for s in STREAMS if s.id == 'simplify:newgrad')
    row = {**simplify_fixture_rows()[0], 'title': title}
    assert bool(simplify_rows(stream, [row])) == accepted


def test_simplify_newgrad_community_age_and_official_source_dates():
    now = 1790636503
    stream = next(s for s in STREAMS if s.id == 'simplify:newgrad')
    row = {**simplify_fixture_rows(now)[0], 'source': 'Community', 'title': 'Software Engineer',
           'date_posted': now - 120 * 86400}
    assert len(simplify_rows(stream, [row], observed_at=now)) == 1
    row['date_posted'] -= 86400
    assert simplify_rows(stream, [row], observed_at=now) == []
    row.update(source='Simplify', title='New Grad Software Engineer')
    assert len(simplify_rows(stream, [row], observed_at=now)) == 1
    row['date_posted'] = 1748761200
    assert simplify_rows(stream, [row], observed_at=now) == []


@pytest.mark.parametrize('change', [
    {'active': 'false'}, {'is_visible': None}, {'category': None}, {'date_posted': None},
    {'date_posted': float('nan')}, {'terms': 'Summer 2027'}, {'locations': 'CA'}, {'id': ''}])
def test_simplify_invalid_json_preserves_existing_collection(tmp_path, monkeypatch, change):
    stream = next(s for s in STREAMS if s.id == 'simplify:internship')
    rows = simplify_fixture_rows()
    store = Store(tmp_path / 'jobs.sqlite')
    store.ingest(stream.id, simplify_rows(stream, rows), 'initial', scoped_only=True)
    before = store.search(active_only=True)['jobs']
    invalid_rows = [{**rows[0], **change}, *rows[1:]]
    # Return invalid data directly so NaN can exercise the parser validation too.
    async def bad_fetch(client, actual_stream, store=None):
        return simplify_rows(actual_stream, invalid_rows)
    monkeypatch.setattr(sources, 'ACTIVE_STREAMS', [stream])
    monkeypatch.setattr(sources, 'fetch_stream', bad_fetch)
    result = asyncio.run(sources.collect(store, [stream.id]))
    assert result[0]['ok'] is False
    assert store.search(active_only=True)['jobs'] == before


def test_simplify_non_list_and_empty_payload_preserve_snapshot(tmp_path, monkeypatch):
    stream = next(s for s in STREAMS if s.id == 'simplify:internship')
    with pytest.raises(ValueError, match='not a list'):
        simplify_rows(stream, {'error': 'upstream failure'})
    store = Store(tmp_path / 'jobs.sqlite')
    store.ingest(stream.id, simplify_rows(stream, simplify_fixture_rows()), 'initial', scoped_only=True)
    async def empty_fetch(client, actual_stream, store=None):
        return simplify_rows(actual_stream, [])
    monkeypatch.setattr(sources, 'ACTIVE_STREAMS', [stream])
    monkeypatch.setattr(sources, 'fetch_stream', empty_fetch)
    result = asyncio.run(sources.collect(store, [stream.id]))
    assert not result[0]['ok'] and 'Empty source snapshot' in result[0]['error']
    assert len(store.search(active_only=True)['jobs']) == 3


def test_real_feed_embed_and_eightfold_urls_do_not_abort_the_collection(tmp_path):
    urls = [
        'https://boards.greenhouse.io/embed/job_app?token=7669159003&utm_source=Simplify&ref=Simplify',
        'https://qualcomm.eightfold.ai/careers/job/446721063770?utm_source=Simplify',
        'https://bostonscientific.eightfold.ai/careers/job/563602813542900',
    ]
    rows = [{**row, 'url': url} for row, url in zip(simplify_fixture_rows(), urls)]
    selected = simplify_rows(next(s for s in STREAMS if s.id == 'simplify:newgrad'), rows)
    store = Store(tmp_path / 'jobs.sqlite')
    store.ingest('simplify:newgrad', selected, 'fixture')
    assert len(store.search()['jobs']) == 3


def test_speedy_real_heading_levels_posting_column_and_stable_ids():
    from hashlib import sha256
    content = '''## 2027 USA AI Internships :books::eagle:
### FAANG+
| Company | Position | Location | Posting | Age |
|---|---|---|---|---|
| Example | AI | CA | <a href="https://example.com/ai">Apply</a> | 0d |
### Quant
| Company | Position | Location | Salary | Posting | Age |
|---|---|---|---|---|---|
| Example | Quant | NY | $100k | <a href="https://example.com/quant">Apply</a> | 1d |
### Other
| Company | Position | Location | Posting | Age |
|---|---|---|---|---|
| Example | ML | CA | <a href="https://example.com/ml">Apply</a> | 2d |
'''
    rows = speedy_rows(next(s for s in STREAMS if s.id == "speedyapply:AI:internship"), content)
    assert [r['section'] for r in rows] == ['FAANG+', 'Quant', 'Other']
    assert [r['category'] for r in rows] == ['AI/ML/Data', 'Quant', 'AI/ML/Data']
    assert rows[1]['source_id'] == sha256(('2027 USA AI Internships :books::eagle:|https://example.com/quant').encode()).hexdigest()[:24]
    assert rows[1]['source_url'].endswith('#quant')


@pytest.mark.parametrize('scope', ['readme-three-tracks-v1', 'json-three-tracks-v2'])
def test_prune_retired_simplify_preserves_history_and_shared_jobs(tmp_path, scope):
    from jobs_radar.identity import identity, stable_id
    store = Store(tmp_path / 'prune.sqlite')
    records = [{**observation(url='https://example.com/'+key), 'source_id':key} for key in ['keep','unused','touched','shared']]
    store.ingest('simplify:newgrad', records, 'old')
    touched = stable_id(identity('https://example.com/touched'))
    with store.connect(True) as c:
        c.execute("UPDATE applications SET status='needs_input',version=1 WHERE job_id=?", (touched,))
    store.ingest('speedyapply:SWE:newgrad', [{**records[3], 'source':'speedyapply'}], 'other')
    with pytest.raises(ValueError, match='scoped collection'):
        store.prune_simplify('simplify:newgrad')
    store.ingest('simplify:newgrad', [{**records[0], 'collection_scope':scope, 'category':'Software'}], 'scoped')
    before = store.progress()
    assert store.prune_simplify('simplify:newgrad', dry_run=True)['discarded_observations'] == 2
    assert len(store.get_jobs([touched])[0]['all_sources']) == 1
    store.prune_simplify('simplify:newgrad')
    assert store.get_jobs([touched])[0]['status'] == 'needs_input'
    assert not store.get_jobs([stable_id(identity('https://example.com/unused'))])
    assert store.get_jobs([stable_id(identity('https://example.com/shared'))])
    reopened = Store(store.path)
    assert {j['id'] for j in reopened.search(active_only=False)['jobs']} == {
        stable_id(identity('https://example.com/keep')), stable_id(identity('https://example.com/shared'))}
    assert reopened.progress()['counts']['needs_input'] == before['counts']['needs_input']
    # A returning, unchanged source still needs its pruned index entry.
    reopened.ingest('simplify:newgrad', records, 'reappeared')
    assert len(reopened.search(sources=['simplify'])['jobs']) == len(records)


def vansh_row(now, key='a', **change):
    return {'id': key, 'company_name': 'Employer', 'title': 'Software Engineer Intern',
            'url': 'https://go.vansh.nyc/' + key, 'locations': ['New York, NY'], 'active': True,
            'is_visible': True, 'date_posted': now - 86400, 'season': 'Summer',
            'sponsorship': 'Other', 'source': 'vanshb03', **change}


@pytest.mark.parametrize('kind,change,kept', [
    ('internship', {}, True), ('internship', {'season': 'Fall'}, False),
    ('internship', {'active': False}, False), ('internship', {'is_visible': False}, False),
    ('internship', {'date_posted_days': 59}, True), ('internship', {'date_posted_days': 60}, False),
    ('newgrad', {'season': None, 'title': 'Software Engineer I', 'date_posted_days': 120}, True),
    ('newgrad', {'season': None, 'title': 'Software Engineer I', 'date_posted_days': 121}, False)])
def test_vansh_scope_windows(kind, change, kept):
    now = 1794000000
    days = change.pop('date_posted_days', None)
    row = vansh_row(now, **change, **({'date_posted': now - days * 86400 - 1} if days is not None else {}))
    stream = configured_streams(2027)
    stream = next(s for s in stream if s.id == 'vanshb03:' + kind)
    assert bool(sources.vansh_rows(stream, [row], observed_at=now)) is kept


def test_vansh_internship_rejects_invalid_season():
    stream = next(s for s in configured_streams(2027) if s.id == 'vanshb03:internship')
    with pytest.raises(ValueError, match='season'):
        sources.vansh_rows(stream, [vansh_row(time.time(), season=None)])


def test_vansh_go_links_resolve_once_and_dedupe_with_simplify(tmp_path):
    now = time.time()
    stream = next(s for s in configured_streams(2027) if s.id == 'vanshb03:internship')
    ats = 'https://jobs.lever.co/acme/11111111-2222-3333-4444-555555555555'
    rows = sources.vansh_rows(stream, [vansh_row(now, 'a'), vansh_row(now, 'b'),
                                       vansh_row(now, 'c', url='https://jobs.ashbyhq.com/acme/12345678-aaaa-bbbb-cccc-1234567890ab'),
                                       vansh_row(now, 'd', url='https://go.vansh.nyc/a')])
    asked = []
    def handler(request):
        asked.append(str(request.url))
        assert request.method == 'HEAD'
        if request.url.path == '/a':
            return httpx.Response(302, headers={'location': ats})
        return httpx.Response(404)
    async def run(known):
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await sources.resolve_go_links(client, [dict(r) for r in rows], known)
    resolved = asyncio.run(run({}))
    # An unresolved link waits for the next run; direct ATS links need no request.
    assert [r['source_id'] for r in resolved] == ['a', 'c', 'd'] and resolved[0]['apply_url'] == resolved[-1]['apply_url'] == ats
    assert sorted(asked) == ['https://go.vansh.nyc/a', 'https://go.vansh.nyc/b']
    store = Store(tmp_path / 'jobs.sqlite')
    store.ingest('simplify:internship', [{**observation(url=ats), 'kind': 'internship'}], 'simplify', scoped_only=True)
    store.ingest(stream.id, resolved, 'vansh', scoped_only=True)
    with store.connect() as c:
        jobs = {(r[0], r[1]): r[2] for r in c.execute('SELECT stream,source_id,job_id FROM observations')}
    # The resolved go link joins the Simplify job; the direct link is its own job.
    assert jobs[(stream.id, 'a')] == jobs[('simplify:internship', 'source1')]
    assert len(set(jobs.values())) == 2
    asked.clear()
    _, links = sources.vansh_history(store, stream.id)
    assert [r['source_id'] for r in asyncio.run(run(links))] == ['a', 'c', 'd']
    assert asked == ['https://go.vansh.nyc/b']


def test_vansh_broad_redirect_failure_keeps_previous_snapshot():
    now = time.time()
    stream = next(s for s in configured_streams(2027) if s.id == 'vanshb03:internship')
    rows = sources.vansh_rows(stream, [vansh_row(now, str(i)) for i in range(30)])
    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(503))) as client:
            return await sources.resolve_go_links(client, rows, {})
    with pytest.raises(ValueError, match='old snapshot retained'):
        asyncio.run(run())


def test_downloads_yield_in_source_order_for_every_four_feed_completion_order(monkeypatch, tmp_path):
    from itertools import permutations

    store = Store(tmp_path / 'feeds.sqlite')
    monkeypatch.setattr(store, 'storage_health', lambda: {'low_disk': False})
    streams = sources.ACTIVE_STREAMS[:4]
    async def exercise(order):
        tasks_started = asyncio.Event()
        release = {s.id: asyncio.Event() for s in streams}
        finished = {s.id: asyncio.Event() for s in streams}
        started = []
        async def fetch(client, stream, store):
            started.append(stream.id)
            if len(started) == 4:
                tasks_started.set()
            await release[stream.id].wait()
            finished[stream.id].set()
            if stream == streams[1]:
                raise ValueError('synthetic unavailable feed')
            return stream.id
        monkeypatch.setattr(sources, 'fetch_stream', fetch)
        async def download():
            return [(s.id, rows) async for s, rows in sources.fetch_batches(None, streams, store)]
        task = asyncio.create_task(download())
        await asyncio.wait_for(tasks_started.wait(), 3)
        for stream in order:
            release[stream.id].set()
            await finished[stream.id].wait()
        rows = await task
        assert [key for key, _ in rows] == [s.id for s in streams]
        assert [isinstance(value, ValueError) for _, value in rows] == [False, True, False, False]
        assert all(key == value for key, value in rows if not isinstance(value, ValueError))
    for order in permutations(streams):
        asyncio.run(exercise(order))


def test_cancelling_collection_releases_the_lock_and_all_inflight_downloads(monkeypatch, tmp_path):
    store = Store(tmp_path / 'cancel.sqlite')
    monkeypatch.setattr(store, 'storage_health', lambda: {'low_disk': False})
    async def exercise():
        ready = asyncio.Event()
        active = set()
        async def wait(client, stream, store):
            active.add(stream.id)
            if len(active) == 4:
                ready.set()
            try:
                await asyncio.Future()
            finally:
                active.remove(stream.id)
        monkeypatch.setattr(sources, 'fetch_stream', wait)
        task = asyncio.create_task(sources.collect(store))
        await asyncio.wait_for(ready.wait(), 3)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert not active
    asyncio.run(exercise())
    with store.connect() as c:
        assert c.execute("SELECT 1 FROM locks WHERE name='collector'").fetchone() is None


@pytest.mark.parametrize('failure_index', [0, 3, 4, 7])
def test_failed_parallel_feed_keeps_its_old_snapshot_and_other_feeds_advance(monkeypatch, tmp_path, failure_index):
    store = Store(tmp_path / 'snapshots.sqlite')
    streams = sources.ACTIVE_STREAMS
    monkeypatch.setattr(store, 'storage_health', lambda: {'low_disk': False})
    def rows(s, revision):
        return [{**observation(s.source, url=f'https://example.org/{s.id}/{revision}'),
                 'source_id': revision, 'kind': s.kind, 'category': 'Software'}]
    for stream in streams:
        store.ingest(stream.id, rows(stream, 'old'), 'previous')
    async def fetch(client, stream, store):
        if stream == streams[failure_index]:
            raise ValueError('synthetic unavailable feed')
        return rows(stream, 'new')
    async def offline(*args):
        return []
    monkeypatch.setattr(sources, 'fetch_stream', fetch)
    monkeypatch.setattr('jobs_radar.cross_platform_identity.check_redirects', offline)
    monkeypatch.setattr('jobs_radar.workday_identity.refresh', offline)
    monkeypatch.setattr('jobs_radar.public_posting_identity.refresh', offline)
    commits = []
    ingest = store.ingest
    def save(stream, *args, **kwargs):
        count = ingest(stream, *args, **kwargs)
        commits.append(stream)
        return count
    monkeypatch.setattr(store, 'ingest', save)
    results = asyncio.run(sources.collect(store))
    assert [r['stream'] for r in results] == [s.id for s in streams]
    assert commits == [s.id for i, s in enumerate(streams) if i != failure_index]
    assert [r['ok'] for r in results] == [i != failure_index for i in range(len(streams))]
    with store.connect() as c:
        live = dict(c.execute('SELECT stream,source_id FROM observations WHERE present=1'))
    assert live == {s.id: 'old' if i == failure_index else 'new' for i, s in enumerate(streams)}


def test_first_feed_can_be_consumed_while_a_later_download_is_still_pending(tmp_path, monkeypatch):
    from contextlib import aclosing

    store = Store(tmp_path / 'blocked-peer.sqlite')
    monkeypatch.setattr(store, 'storage_health', lambda: {'low_disk': False})
    first, later = sources.ACTIVE_STREAMS[:2]
    async def exercise():
        started, stopped = asyncio.Event(), asyncio.Event()
        async def fetch(client, stream, store):
            if stream == first:
                await started.wait()
                return 'ready'
            started.set()
            try:
                await asyncio.Future()
            finally:
                stopped.set()
        monkeypatch.setattr(sources, 'fetch_stream', fetch)
        async with aclosing(sources.fetch_batches(None, (first, later), store)) as feeds:
            assert await asyncio.wait_for(anext(feeds), 2) == (first, 'ready')
            assert not stopped.is_set()
        assert stopped.is_set()
    asyncio.run(exercise())
