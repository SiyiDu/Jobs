import json

import httpx
import pytest

from jobs_radar import board_query, job_details, role_scope, title_levels
from jobs_radar.board import Board
from jobs_radar.luna_screening import ScreeningError
from judged import judge_families
from test_job_details import GH, api, client_for, model_for, run, seed

BROAD = 'General programming coursework suffices. Join the Maps team.'
SPECIFIC = 'Prior experience building compilers required. Team matching follows the program.'


def provider(calls, choices):
    def handler(request):
        assert request.url.path.endswith('/decisions')
        body = json.loads(request.content)
        inputs = json.loads(body['input'][1]['content'])
        calls.append(inputs)
        answers = []
        for q in body['questions']:
            question, ref = q['name'].split('_', 1)
            assert set(inputs[ref]) == {'title', 'posting'}
            answer = choices[inputs[ref]['posting']][0 if question == 'work' else 1]
            answers.append(dict(type='choice', name=q['name'], choice=answer, confidence=0.98))
        return httpx.Response(200, json={'answers': answers})
    return httpx.Client(transport=httpx.MockTransport(handler))


def read(store, client, before_write=lambda c: None, batches=4):
    return role_scope.read(store, client, batches, before_write, job_details.MODEL_POSTING)


def posting(store, url, text):
    with store.connect(True) as c:
        c.execute("INSERT OR REPLACE INTO job_details(job_id,url,status,fetched_at,text,facts) "
                  "SELECT job_id,?,'ok',0,?,? FROM board_jobs WHERE json_extract(payload,'$.apply_url')=?",
                  (url, text, json.dumps({'posting_sha256': job_details.posting_hash(text)}), url))


def test_identical_titles_different_requirements_and_independent_hiring_scope(tmp_path):
    store = seed(tmp_path, [GH+'1', GH+'2', GH+'3'])
    judge_families(store)
    with store.connect(True) as c:
        c.execute("INSERT INTO decisions VALUES('title_level',?,'Software Engineer, New Grad','new_grad',0.99,0)",
                  (title_levels.POLICY,))
    board = Board(store)
    calls = []
    with provider(calls, {'': ('unknown','unknown'), BROAD: ('general','team'), SPECIFIC: ('specialized','pooled')}) as ai:
        assert read(store, ai) == 1  # One title-only input across all three openings.
        assert all(r['tier'] == 2 and not r['general_hire'] for r in board.list()['jobs'])
        posting(store, GH+'1', BROAD)
        posting(store, GH+'2', SPECIFIC)
        posting(store, GH+'3', SPECIFIC)
        assert read(store, ai) == 2 and read(store, ai) == 0
        assert [len(c) for c in calls] == [1, 2]
        def result(rows):
            return [(r['tier'], r['development_scope'], r['hiring_scope'], r['general_hire']) for r in rows]
        jobs = board.list()['jobs']
        schedule = board_query.schedule(store, kind='newgrad', tiers=None, status='not_started', limit=10, cursor=None)
        assert result(jobs) == result(schedule['jobs']) == [(1,'general','team',True), (2,'specialized','pooled',False),
                                                           (2,'specialized','pooled',False)]
        assert board.list(view='week')['tiers'] == [1, 2, 0]
        posting(store, GH+'1', SPECIFIC)
        assert read(store, ai) == 0 and board.list(view='week')['tiers'] == [0, 3, 0]
    with store.connect() as c:
        stored = c.execute("SELECT input FROM decisions WHERE judgment IN ('development_scope','hiring_scope')").fetchall()
        assert len(stored) == 6 and all(BROAD not in r[0] and SPECIFIC not in r[0] for r in stored)


def test_no_title_or_stale_posting_fallback_after_a_jd_change(tmp_path):
    store = seed(tmp_path, [GH+'1'])
    with provider([], {'': ('general','unknown'), BROAD: ('general','team')}) as ai:
        assert read(store, ai) == 1
        posting(store, GH+'1', BROAD)
        assert Board(store).list()['jobs'][0]['development_scope'] == 'unknown'
        assert read(store, ai) == 1
        posting(store, GH+'1', SPECIFIC)
        row = Board(store).list()['jobs'][0]
        assert row['development_scope'] == row['hiring_scope'] == 'unknown' and not row['general_hire']
        with store.connect(True) as c:
            c.execute("UPDATE job_details SET url='https://example.org/old'")
        assert read(store, ai) == 0
        row = Board(store).list()['jobs'][0]
        assert row['development_scope'] == 'general' and row['hiring_scope'] == 'unknown'


def test_refusals_are_unknown_and_failed_requests_or_lost_leases_do_not_save(tmp_path):
    store = seed(tmp_path, [GH+'1'])
    def fail(c): raise ScreeningError('lost_lease')
    with httpx.Client(transport=httpx.MockTransport(lambda req: httpx.Response(503))) as ai:
        with pytest.raises(ScreeningError): read(store, ai)
    with provider([], {'': ('invalid','invalid')}) as ai:
        with pytest.raises(ScreeningError): read(store, ai, fail)
        assert read(store, ai) == 1 and read(store, ai) == 0
    row = Board(store).list()['jobs'][0]
    assert row['development_scope'] == row['hiring_scope'] == 'unknown' and not row['general_hire']


def test_scheduled_job_reads_after_fetch_and_never_reasks_unchanged_inputs(tmp_path):
    store = seed(tmp_path, [GH+'1'])
    with client_for({api(1): {'content': BROAD}}) as web, model_for() as ai:
        assert run(store, client=web, model_client=ai)['role_scopes'] == 1
        assert run(store, client=web, model_client=ai)['role_scopes'] == 0
    with store.connect() as c:
        assert json.loads(c.execute("SELECT input FROM decisions WHERE judgment='development_scope'").fetchone()[0])[1]


def test_cited_research_suppresses_a_conflicting_general_label_everywhere(tmp_path):
    store = seed(tmp_path, [GH+'1'])
    text = 'Investigate fundamental research questions using software.'
    posting(store, GH+'1', text)
    with store.connect(True) as c:
        c.execute("""UPDATE job_details SET facts=json_set(facts,'$.primary_work','ai_ml',
                     '$.focus','research','$.primary_work_quote',?)""", (text,))
    with provider([], {text: ('general','team')}) as ai:
        assert read(store, ai) == 1
    board = Board(store)
    schedule = board_query.schedule(store, kind='newgrad', tiers=[3], status='not_started', limit=10, cursor=None)
    for row in (board.list()['jobs'][0], schedule['jobs'][0]):
        assert row['tier'] == 3 and row['rank_reason'] == '研究为主'
        assert row['development_scope'] == 'other' and not row['general_hire']
        assert row['hiring_scope'] == 'team'
    assert board.list(view='week')['tiers'] == [0, 0, 1]
