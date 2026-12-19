import json
import sys
from pathlib import Path

import httpx

from jobs_radar import board_index, job_priority, role_families, title_families, title_levels
from jobs_radar.board import Board
from jobs_radar.company_directions import set_direction
from jobs_radar.job_details import run
from jobs_radar.store import Store
from judged import judge_families
from test_job_details import GH, POSTING, api, client_for, item, model_for
from test_store import observation

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'deploy'))
import verify_role_families

SOURCE = Path(__file__).resolve().parents[1] / 'jobs_radar'


def seed(tmp_path, titles, kind='newgrad'):
    store = Store(tmp_path / 'families.sqlite')
    store.ingest('simplify:' + kind, [{**observation(company='Ledgerly', url=f'https://example.org/{kind}/{index}'),
                                       'source_id': f'{kind}-{index}', 'title': title, 'kind': kind}
                                      for index, title in enumerate(titles)], 'seed', scoped_only=True)
    with store.connect(True) as c:
        c.executemany("INSERT OR REPLACE INTO decisions VALUES('title_level',?,?,'new_grad',0.99,0)",
                      [(title_levels.POLICY, title) for title in titles])
    set_direction(store, 'Ledgerly', 'fintech_payments', 0)
    return store


def rows(store, kind='newgrad'):
    return {row['title']: (row['tier'], row['role_family'], row['role_basis']) for row in Board(store).list(kind=kind)['jobs']}


def provider(families, calls=None, default=('software', 0.95)):
    def handler(request):
        body = json.loads(request.content)
        if calls is not None: calls.append(body)
        answers = []
        for question in body['questions']:
            reply = families.get(question['instructions'].removeprefix('Job title: '), default)
            answers.append({'name': question['name'], **reply} if isinstance(reply, dict)
                           else {'type': 'choice', 'name': question['name'], 'choice': reply[0], 'confidence': reply[1]})
        return httpx.Response(200, json={'answers': answers})
    return httpx.Client(transport=httpx.MockTransport(handler))


def test_the_same_title_lands_in_the_tier_its_judged_family_gives(tmp_path):
    title = 'Quantitative Developer, New Grad'
    tiers = {}
    for family in sorted(role_families.FAMILIES):
        store = seed(tmp_path / family, [title])
        judge_families(store, {title: family})
        tiers[family] = rows(store)[title]
    assert tiers['software'] == (1, 'software', 'title')
    assert tiers['ai_ml'] == (2, 'ai_ml', 'title')
    assert tiers['data_engineering'] == (2, 'data_engineering', 'title')
    assert all(tiers[family][0] == 3 for family in role_families.FAMILIES - {'software', 'ai_ml', 'data_engineering', 'unknown'})
    assert tiers['unknown'] == (2, 'unknown', 'unknown') and tiers['quant'] == (3, 'quant', 'title')


def test_an_unjudged_or_refused_title_has_no_family_and_a_leaning_software_title_is_software(tmp_path):
    titles = ['Backend Engineer, New Grad', 'Platform Engineer, New Grad', 'Systems Engineer, New Grad',
              'Web Engineer, New Grad', 'Hardware Engineer, New Grad']
    store = seed(tmp_path, titles)
    assert set(rows(store).values()) == {(2, 'unknown', 'unknown')}
    with provider({titles[1]: ('software', 0.3), titles[2]: {'type': 'refusal'},
                   titles[3]: ('software', title_families.THRESHOLD),
                   titles[4]: ('hardware', title_families.THRESHOLD - 0.01)}) as client:
        assert title_families.read(store, client, max_batches=5) == 5
    # A title most likely software
    # counts at any confidence. A less confident hardware answer stays unknown.
    assert rows(store) == {titles[0]: (1, 'software', 'title'), titles[1]: (1, 'software', 'title'),
                           titles[2]: (2, 'unknown', 'unknown'), titles[3]: (1, 'software', 'title'),
                           titles[4]: (2, 'unknown', 'unknown')}


def test_leaning_ml_title_without_a_posting_still_gets_tier_two(tmp_path):
    title = 'New Grad 2027: Machine Learning Engineer, Ads Delivery'
    store = seed(tmp_path, [title])
    judge_families(store, {title: 'ai_ml'}, confidence=0.6)
    assert rows(store)[title] == (2, 'ai_ml', 'title')


def test_source_titles_judged_into_different_families_leave_the_role_unknown_unless_one_is_software(tmp_path):
    store = seed(tmp_path, ['Trading Engineer, New Grad'])
    url = 'https://example.org/newgrad/0'
    store.ingest('speedyapply:SWE:newgrad', [{**observation('speedyapply', company='Ledgerly', url=url),
                                              'source_id': 'other', 'title': 'Quant Developer, New Grad'}], 'second')
    with store.connect() as c:
        assert {row[0] for row in c.execute('SELECT title FROM board_source_titles')} == {
            'Trading Engineer, New Grad', 'Quant Developer, New Grad'}
    judge_families(store, {'Trading Engineer, New Grad': 'hardware', 'Quant Developer, New Grad': 'quant'})
    assert set(rows(store).values()) == {(2, 'unknown', 'unknown')}
    judge_families(store, {'Quant Developer, New Grad': 'software'})
    assert set(rows(store).values()) == {(1, 'software', 'title')}


def test_unsure_and_unknown_source_titles_abstain(tmp_path):
    store = seed(tmp_path, ['Software Engineer, New Grad'])
    url = 'https://example.org/newgrad/0'
    store.ingest('speedyapply:SWE:newgrad', [{**observation('speedyapply', company='Ledgerly', url=url),
                                              'source_id': 'other', 'title': 'Tech Accelerate Program'},
                                             {**observation('speedyapply', company='Ledgerly', url=url),
                                              'source_id': 'third', 'title': 'Product Engineer New Grad'}], 'second')
    with provider({'Software Engineer, New Grad': ('software', 0.99), 'Tech Accelerate Program': ('unknown', 0.99),
                   'Product Engineer New Grad': ('hardware', title_families.THRESHOLD - 0.01)}) as client:
        title_families.read(store, client, max_batches=5)
    assert set(rows(store).values()) == {(1, 'software', 'title')}


def test_each_role_looks_up_only_its_own_source_titles(tmp_path):
    store = seed(tmp_path, ['Software Engineer, New Grad'])
    with store.connect() as c:
        plan = [row[3] for row in c.execute('EXPLAIN QUERY PLAN SELECT ' + title_families.COLUMN + ' FROM board_jobs b')]
    searches = [step.split()[1] for step in plan if step.startswith('SEARCH')]
    assert searches == ['st', 'tf'], plan


def test_posting_work_and_reviewed_duties_come_before_the_title_judgment(tmp_path):
    store = seed(tmp_path, ['Software Engineer, New Grad', 'Trading Analyst, New Grad'])
    judge_families(store, {'Software Engineer, New Grad': 'software', 'Trading Analyst, New Grad': 'quant'})
    board = Board(store)
    jobs = {row['title']: row for row in board.list()['jobs']}
    software, trading = jobs['Software Engineer, New Grad'], jobs['Trading Analyst, New Grad']
    # A reviewed duty classification wins over the title judgment.
    evidence = [{'url': software['apply_url'], 'quote': 'Build data ingestion pipelines.', 'observed_at': '2026-11-13T00:00:00Z'}]
    board.review(software['id'], 'newgrad', 'keep', 'eligible', 'Read responsibilities', [], software['fingerprint'],
                 software['review_version'] or 0, 'family-duties', role_family='data_engineering', role_evidence=evidence)
    # The posting's stated primary work wins over the title judgment.
    with store.connect(True) as c:
        c.execute("INSERT INTO job_details(job_id,url,status,fetched_at,facts,facts_policy) VALUES(?,?,'ok',0,?,'test')",
                  (trading['id'], trading['apply_url'], json.dumps({'primary_work': 'software', 'primary_work_quote': 'build services'})))
    listed = {row['title']: row for row in board.list()['jobs']}
    assert listed['Software Engineer, New Grad']['role_basis'] == 'duties' and listed['Software Engineer, New Grad']['tier'] == 2
    assert listed['Trading Analyst, New Grad']['role_family'] == 'quant' and listed['Trading Analyst, New Grad']['tier'] == 1


def test_titles_of_both_kinds_are_judged_once_in_batches(tmp_path):
    store = seed(tmp_path, ['Engineer A', 'Engineer B', 'Engineer C'])
    store.ingest('simplify:internship', [{**observation(company='Ledgerly', url=f'https://example.org/internship/{index}'),
                                          'source_id': f'i-{index}', 'title': title, 'kind': 'internship'}
                                         for index, title in enumerate(['Engineer A', 'Engineering Intern', ''])], 'seed')
    calls = []
    with provider({}, calls) as client:
        assert title_families.read(store, client, max_batches=1, batch_size=2) == 2
        assert title_families.read(store, client, max_batches=5, batch_size=2) == 2
        assert title_families.read(store, client, max_batches=5) == 0
    asked = [q['instructions'] for call in calls for q in call['questions']]
    assert sorted(asked) == ['Job title: Engineer A', 'Job title: Engineer B', 'Job title: Engineer C', 'Job title: Engineering Intern']
    question = calls[0]['questions'][0]
    assert [choice['value'] for choice in question['choices']] == list(role_families.DESCRIPTIONS)
    assert calls[0]['input'][0]['content'] == title_families.GUIDANCE
    # A role with an empty source title stays unknown.
    assert {row['title']: row['role_family'] for row in Board(store).list(kind='internship')['jobs']}[''] == 'unknown'


def test_changed_wording_asks_every_title_again(tmp_path):
    store = seed(tmp_path, ['Software Engineer, New Grad'])
    with store.connect(True) as c:
        c.execute("INSERT INTO decisions VALUES(?,'older-policy','Software Engineer, New Grad','software',0.99,0)",
                  (title_families.JUDGMENT,))
    assert rows(store)['Software Engineer, New Grad'][1] == 'unknown'
    with provider({}) as client:
        assert title_families.read(store, client, max_batches=5) == 1
    with store.connect() as c:
        assert {row[0] for row in c.execute('SELECT policy FROM decisions WHERE judgment=?', (title_families.JUDGMENT,))} == {
            title_families.POLICY}


def test_the_scheduled_run_judges_title_families(tmp_path):
    store = Store(tmp_path / 'run.sqlite')
    store.ingest('simplify:newgrad', [{**observation(url=GH + '1'), 'source_id': '1', 'title': 'Software Engineer, New Grad',
                                       'source_url': GH + '1'}], 'seed', scoped_only=True)
    judged = []
    with client_for({api(1): {'content': POSTING}}) as web, model_for(item(), judged=judged, family='software') as ai:
        result = run(store, client=web, model_client=ai)
    assert result['families'] == 1 and judged.count('Job title: Software Engineer, New Grad') == 2
    assert Board(store).list()['jobs'][0]['role_family'] == 'software'


def test_no_code_reads_title_wording_to_decide_the_work():
    assert not hasattr(role_families, 'title_family') and not hasattr(role_families, 'classify')
    assert not hasattr(job_priority, 'ENGINEER') and not hasattr(board_index, 'classify')
    for name in ('role_families.py', 'title_families.py', 'job_priority.py'):
        assert 'import re' not in (SOURCE / name).read_text().splitlines()


def test_the_labeled_titles_cover_every_family():
    cases = verify_role_families.load()
    assert {family for case in cases for family in case['accept']} == role_families.FAMILIES
    answers = {case['title']: (case['accept'][0], 0.95) for case in cases}
    answers[cases[0]['title']] = ('quant', 0.95)
    answers[cases[1]['title']] = ('software', title_families.THRESHOLD - 0.01)
    summary = verify_role_families.compare(cases, answers, title_families.THRESHOLD)
    assert [row['title'] for row in summary['wrong']] == [cases[0]['title']]
    assert [row['title'] for row in summary['unsure']] == [cases[1]['title']]
