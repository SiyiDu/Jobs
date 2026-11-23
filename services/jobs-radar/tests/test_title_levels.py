import json
import sys
from pathlib import Path

import httpx
import pytest

from jobs_radar import decisions, title_levels
from jobs_radar.board import Board
from jobs_radar.luna_screening import ScreeningError
from jobs_radar.store import Store
from judged import judge_families
from test_store import observation

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'deploy'))
import verify_title_levels


def seed(tmp_path, titles, kind='newgrad'):
    store = Store(tmp_path / 'titles.sqlite')
    add(store, titles, kind)
    return store


def add(store, titles, kind='newgrad'):
    store.ingest('simplify:' + kind, [{**observation(url=f'https://example.org/{kind}/{index}'), 'source_id': f'{kind}-{index}',
                                       'title': title, 'kind': kind} for index, title in enumerate(titles)], 'seed', scoped_only=True)


def provider(levels, calls=None, default=('unspecified', 0.99)):
    """Answer each title from `levels`: (level, confidence), a raw answer dict, or the default."""
    def handler(request):
        body = json.loads(request.content)
        if calls is not None: calls.append(body)
        answers = []
        for question in body['questions']:
            reply = levels.get(question['instructions'].removeprefix('Job title: '), default)
            answers.append({'name': question['name'], **reply} if isinstance(reply, dict)
                           else {'type': 'choice', 'name': question['name'], 'choice': reply[0], 'confidence': reply[1]})
        return httpx.Response(200, json={'answers': answers})
    return httpx.Client(transport=httpx.MockTransport(handler))


def stored(store):
    with store.connect() as c:
        return {row['input']: (row['choice'], row['confidence']) for row in c.execute(
            'SELECT * FROM decisions WHERE judgment=? AND policy=?', (title_levels.JUDGMENT, title_levels.POLICY))}


def tiers(store, view='jobs'):
    return {row['title']: (row['tier'], [reason['label'] for reason in row['tier_reasons']])
            for row in Board(store).list(view=view)['jobs']}


def test_each_full_time_title_is_judged_once_as_a_closed_choice(tmp_path):
    store = seed(tmp_path, ['Software Engineer, New Grad', 'Senior Software Engineer', 'Software Engineer, New Grad'])
    add(store, ['Backend Engineer Intern'], 'internship')
    calls = []
    with provider({'Software Engineer, New Grad': ('new_grad', 0.98), 'Senior Software Engineer': ('senior', 0.97)}, calls) as client:
        assert title_levels.read(store, client, max_batches=5) == 2
        assert title_levels.read(store, client, max_batches=5) == 0
    assert len(calls) == 1 and calls[0]['model'] == 'gpt-6-luna'
    assert [m['role'] for m in calls[0]['input']] == ['developer', 'user']
    questions = calls[0]['questions']
    # Internship titles are not asked: an internship is early-career by its kind.
    assert sorted(q['instructions'] for q in questions) == ['Job title: Senior Software Engineer', 'Job title: Software Engineer, New Grad']
    assert len({q['name'] for q in questions}) == 2
    assert all(q['type'] == 'choice' and [c['value'] for c in q['choices']] == list(title_levels.LEVELS) for q in questions)
    assert stored(store) == {'Software Engineer, New Grad': ('new_grad', 0.98), 'Senior Software Engineer': ('senior', 0.97)}


def test_ranking_uses_a_confident_level_and_any_early_career_level(tmp_path):
    # The first three titles are ones the earlier title patterns ranked wrongly.
    titles = {'Senior Software Engineer, Internal Tools': ('senior', 0.97), 'Software Engineer I, Backend': ('junior', 0.95),
              'Senior Associate, Software Engineer': ('senior', 0.93), 'Staff Software Engineer': ('senior', 0.6),
              'Software Engineer': ('unspecified', 0.99), 'Junior Developer': ('junior', 0.89),
              'Software Engineer, New Grad': ('new_grad', 0.96),
              # A start date or graduation year leaves the model unsure; an early level still counts.
              'February 2027 - Undergrad Software Engineer': ('new_grad', 0.26)}
    store = seed(tmp_path, list(titles) + ['Not Yet Judged Engineer'])
    judge_families(store)
    assert tiers(store) == {title: (3, []) for title in [*titles, 'Not Yet Judged Engineer']}
    with provider({**titles, 'Not Yet Judged Engineer': {'type': 'refusal'}}) as client:
        title_levels.read(store, client, max_batches=5)
    # No company has a direction yet, so a new-grad title ranks in tier 2; a junior one in tier 3.
    assert tiers(store) == {'Software Engineer I, Backend': (3, []), 'Software Engineer, New Grad': (2, []),
                            'February 2027 - Undergrad Software Engineer': (2, []),
                            'Staff Software Engineer': (3, []), 'Software Engineer': (3, []),
                            'Junior Developer': (3, []), 'Not Yet Judged Engineer': (3, []),
                            'Senior Software Engineer, Internal Tools': (3, ['标题是高级岗位']),
                            'Senior Associate, Software Engineer': (3, ['标题是高级岗位'])}


@pytest.mark.parametrize('reply', [
    {'type': 'refusal'}, {'type': 'choice', 'choice': 'executive', 'confidence': 0.99},
    {'type': 'choice', 'choice': 'senior', 'confidence': 1.5}, {'type': 'choice', 'choice': 'senior', 'confidence': True},
    {'type': 'predicate', 'probability': 0.9},
])
def test_an_unusable_answer_leaves_the_title_without_a_level_and_is_not_asked_again(tmp_path, reply):
    store = seed(tmp_path, ['Senior Software Engineer', 'Software Engineer'])
    calls = []
    with provider({'Senior Software Engineer': reply}, calls) as client:
        assert title_levels.read(store, client, max_batches=5) == 2
        assert title_levels.read(store, client, max_batches=5) == 0
    assert len(calls) == 1
    assert stored(store) == {'Senior Software Engineer': (None, None), 'Software Engineer': ('unspecified', 0.99)}
    assert tiers(store)['Senior Software Engineer'] == (3, [])


def failing(reply):
    return httpx.Client(transport=httpx.MockTransport(lambda request: reply(json.loads(request.content))))


@pytest.mark.parametrize('reply,code', [
    (lambda body: httpx.Response(429, json={'error': {'code': 'rate_limit_exceeded'}}), 'provider_http'),
    (lambda body: httpx.Response(200, text='not json'), 'provider_json'),
    (lambda body: httpx.Response(200, json={'answers': []}), 'provider_shape'),
    (lambda body: httpx.Response(200, json={'answers': [{'type': 'choice', 'name': 'other', 'choice': 'senior', 'confidence': 0.9}
                                                        for _ in body['questions']]}), 'provider_shape'),
])
def test_a_provider_failure_stores_nothing_and_the_next_run_asks_again(tmp_path, reply, code):
    store = seed(tmp_path, ['Senior Software Engineer'])
    with failing(reply) as client, pytest.raises(ScreeningError) as caught:
        title_levels.read(store, client, max_batches=5)
    assert caught.value.code == code and stored(store) == {}
    with provider({'Senior Software Engineer': ('senior', 0.95)}) as client:
        assert title_levels.read(store, client, max_batches=5) == 1
    assert stored(store) == {'Senior Software Engineer': ('senior', 0.95)}


def test_a_changed_judgment_asks_every_title_again_and_drops_the_old_answers(tmp_path):
    store = seed(tmp_path, ['Senior Software Engineer'])
    with store.connect(True) as c:
        decisions.remember(c, title_levels.JUDGMENT, 'older-policy', {'Senior Software Engineer': ('entry', 0.99)})
        decisions.remember(c, 'another_judgment', 'its-policy', {'Senior Software Engineer': ('kept', 0.99)})
    assert tiers(store)['Senior Software Engineer'] == (3, [])
    with provider({'Senior Software Engineer': ('senior', 0.95)}) as client:
        assert title_levels.read(store, client, max_batches=5) == 1
    with store.connect() as c:
        rows = {(row['judgment'], row['policy']) for row in c.execute('SELECT judgment,policy FROM decisions')}
    assert rows == {(title_levels.JUDGMENT, title_levels.POLICY), ('another_judgment', 'its-policy')}


def test_titles_are_asked_in_bounded_batches_newest_first(tmp_path):
    store = seed(tmp_path, [f'Engineer {index}' for index in range(5)])
    calls = []
    with provider({}, calls) as client:
        assert title_levels.read(store, client, max_batches=2, batch_size=2) == 4
        assert title_levels.read(store, client, max_batches=2, batch_size=2) == 1
    assert [len(call['questions']) for call in calls] == [2, 2, 1]
    with pytest.raises(ScreeningError, match='batch_limit'):
        decisions.ask(None, 'guidance', 'subject', [decisions.choice(f't{index}', 'x', {'a': 'A', 'b': 'B'}) for index in range(401)])


def test_the_labeled_titles_cover_every_level_and_are_compared_by_confidence():
    cases = verify_title_levels.load()
    assert {level for case in cases for level in case['accept']} == set(title_levels.LEVELS)
    answers = {case['title']: (case['accept'][0], 0.99) for case in cases}
    answers[cases[0]['title']] = ('senior', 0.99)
    answers[cases[1]['title']] = ('senior', 0.5)
    answers[cases[2]['title']] = None
    summary = verify_title_levels.compare(cases, answers)
    assert summary['titles'] == len(cases)
    assert [row['title'] for row in summary['wrong']] == [cases[0]['title']]
    assert [row['title'] for row in summary['unsure']] == [cases[1]['title']]
    assert summary['unanswered'] == [cases[2]['title']]
