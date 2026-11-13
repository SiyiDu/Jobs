import asyncio
import time
from pathlib import Path

import httpx
import pytest

from jobs_radar import sources
from jobs_radar.board import Board
from jobs_radar.luna_screening import run
from jobs_radar.screening_progress import ScreeningProgress
from jobs_radar.sources import configured_streams, fetch_stream, recorded_categories, vansh_rows
from jobs_radar.store import Store
from test_sources import vansh_row
from test_title_screening import luna

NOW = 1794000000
# Titles the removed vanshb03 title patterns kept out of collection.
FORMERLY_EXCLUDED = ['ASIC Design Engineer Intern', 'Data Analyst Intern', 'Associate Product Manager Intern',
                     'IT Engineer Intern', 'Intern', 'New Grad 2027: Tech Accelerate Program',
                     'Associate, Application Development']


def stream(kind='internship'):
    return next(s for s in configured_streams(2027) if s.id == 'vanshb03:' + kind)


def listing(titles, now=NOW, **change):
    return [{**vansh_row(now, f'v{index}', title=title, url=f'https://example.org/vansh/{index}'), **change}
            for index, title in enumerate(titles)]


@pytest.mark.parametrize('kind', ['internship', 'newgrad'])
def test_titles_the_removed_patterns_kept_out_are_collected_without_a_category(kind):
    rows = vansh_rows(stream(kind), listing(FORMERLY_EXCLUDED), observed_at=NOW)
    assert [r['title'] for r in rows] == FORMERLY_EXCLUDED
    assert {r['category'] for r in rows} == {''}


@pytest.mark.parametrize('change', [
    {'active': False}, {'is_visible': False}, {'season': 'Fall'}, {'date_posted': NOW + 3600},
    {'date_posted': NOW - 60 * 86400 - 1}, {'date_posted': time.mktime((2026, 4, 30, 0, 0, 0, 0, 0, 0))},
    {'title': '   '}])
def test_structured_conditions_still_decide_collection(change):
    assert vansh_rows(stream(), listing(['Data Analyst Intern'], **change), observed_at=NOW) == []


@pytest.mark.parametrize('change,message', [({'active': 'yes'}, 'status'), ({'date_posted': None}, 'date'),
                                            ({'title': None}, 'title'), ({'season': None}, 'season')])
def test_malformed_rows_still_keep_the_previous_snapshot(change, message):
    with pytest.raises(ValueError, match=message):
        vansh_rows(stream(), listing(['IT Engineer Intern'], **change), observed_at=NOW)


def test_newly_collected_roles_wait_for_initial_screening_which_decides_them(tmp_path):
    store = Store(tmp_path / 'vansh.sqlite')
    now = time.time()
    store.ingest(stream().id, vansh_rows(stream(), listing(FORMERLY_EXCLUDED, now), observed_at=now), 'sync', scoped_only=True)
    board = Board(store)
    listed = board.list(kind='internship')['jobs']
    assert {j['title'] for j in listed} == set(FORMERLY_EXCLUDED) and {j['screening'] for j in listed} == {'pending'}
    removed = {'ASIC Design Engineer Intern', 'Data Analyst Intern', 'Associate Product Manager Intern', 'IT Engineer Intern'}
    ScreeningProgress(store).initialize(time.time() - 10)
    with luna(removed) as client:
        result = run(store, client=client)
    assert result['trash'] == len(removed)
    assert {j['title'] for j in board.list(kind='internship', view='trash')['jobs']} == removed
    assert {j['title']: j['screening'] for j in board.list(kind='internship')['jobs']} == {
        title: 'keep' for title in set(FORMERLY_EXCLUDED) - removed}


def test_an_unchanged_row_keeps_its_recorded_category_so_its_screening_stands(tmp_path):
    store = Store(tmp_path / 'recorded.sqlite')
    now = time.time()
    earlier = listing(['Software Engineer Intern', 'Machine Learning Intern'], now)
    # What an earlier collection stored: each row with the track it recorded then.
    store.ingest(stream().id, vansh_rows(stream(), earlier, observed_at=now,
                                         recorded={(r['id'], r['title']): 'Software' for r in earlier}), 'earlier', scoped_only=True)
    assert recorded_categories(store, stream().id) == {('v0', 'Software Engineer Intern'): 'Software',
                                                       ('v1', 'Machine Learning Intern'): 'Software'}
    board = Board(store)
    for job in board.list(kind='internship')['jobs']:
        board.review(job['id'], 'internship', 'keep', 'eligible', 'Screened', [], job['fingerprint'], 0, 'keep-' + job['id'])
    before = {j['title']: j['fingerprint'] for j in board.list(kind='internship')['jobs']}
    current = [earlier[0], {**earlier[1], 'title': 'Machine Learning Engineer Intern'}]
    async def collect():
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(200, json=current))) as client:
            return await fetch_stream(client, stream(), store)
    rows = asyncio.run(collect())
    assert {r['title']: r['category'] for r in rows} == {'Software Engineer Intern': 'Software',
                                                         'Machine Learning Engineer Intern': ''}
    store.ingest(stream().id, rows, 'now', scoped_only=True)
    after = {j['title']: (j['fingerprint'], j['screening']) for j in board.list(kind='internship')['jobs']}
    assert after['Software Engineer Intern'] == (before['Software Engineer Intern'], 'keep')
    assert after['Machine Learning Engineer Intern'][1] == 'pending'


def test_collection_reads_no_title_wording():
    source = (Path(sources.__file__).with_name('vansh_scope.py')).read_text()
    assert 'import re' not in source.splitlines() and 'title_category' not in source
