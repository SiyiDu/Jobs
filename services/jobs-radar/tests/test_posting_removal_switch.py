import json
import sqlite3
import sys
from pathlib import Path

import pytest

from jobs_radar import cli, posting_requirements
from jobs_radar.board import Board
from jobs_radar.job_details import POLICY as FACTS
from jobs_radar.posting_requirements import ACTOR, JUDGMENT, SWITCH
from test_job_details import GH, POSTING, api, seed
from test_posting_requirements import NO_VISA, actors, reviews, run_once

ROUTES = {api(1): {'content': POSTING}, api(2): {'content': POSTING}}


def dump(store):
    with sqlite3.connect(store.path) as c:
        return list(c.iterdump())


def test_the_switch_is_off_unless_the_server_environment_sets_it(monkeypatch):
    monkeypatch.delenv(SWITCH, raising=False)
    assert not posting_requirements.enabled()
    for value in ('0', '', 'true', 'yes'):
        monkeypatch.setenv(SWITCH, value)
        assert not posting_requirements.enabled()
    monkeypatch.setenv(SWITCH, '1')
    assert posting_requirements.enabled()
    compose = (Path(__file__).resolve().parents[1] / 'compose.yaml').read_text()
    assert f'{SWITCH}: ${{{SWITCH}:-0}}' in compose


def test_while_off_nothing_is_removed_and_the_preview_lists_what_would_be(tmp_path, monkeypatch):
    monkeypatch.delenv(SWITCH, raising=False)
    store = seed(tmp_path, [GH + '1', GH + '2'])
    result = run_once(store, ROUTES)
    # The quote is still confirmed, so the preview can show its confidence.
    assert result['requirements'] == 1 and result['removed'] == 0 and result['removal_enabled'] is False
    board = Board(store)
    assert board.list()['total'] == 2 and reviews(store) == {}
    assert all(actors(store, job['id']) == [] for job in board.list()['jobs'])
    before = dump(store)
    preview = cli.posting_removals(store.path)
    assert dump(store) == before
    assert preview['enabled'] is False and preview['threshold'] == posting_requirements.THRESHOLD
    assert preview['would_remove'] == 2 and preview['not_confirmed_yet'] == 0
    jobs = {job['id']: job for job in board.list()['jobs']}
    assert {role['job_id'] for role in preview['roles']} == set(jobs)
    for role in preview['roles']:
        job = jobs[role['job_id']]
        assert role == {'job_id': job['id'], 'kind': 'newgrad', 'company': job['company'], 'title': job['title'],
                        'url': job['apply_url'], 'reason': 'no_sponsorship', 'label': 'JD 写明不担保', 'quote': NO_VISA,
                        'confirmation': 'requirement', 'confidence': 0.97, 'would_remove': True}
    # Turned on, the next run removes exactly the previewed roles.
    monkeypatch.setenv(SWITCH, '1')
    assert run_once(store, ROUTES)['removed'] == 2
    assert {job['id'] for job in board.list(view='trash')['jobs']} == set(jobs)
    assert cli.posting_removals(store.path)['roles'] == []
    # Turned off again, its removals are reopened for screening.
    monkeypatch.setenv(SWITCH, '0')
    again = run_once(store, ROUTES)
    assert again['removed'] == 0 and again['reopened'] == 2
    assert {job['id']: job['screening'] for job in board.list()['jobs']} == {job_id: 'pending' for job_id in jobs}
    assert all(actors(store, job_id) == [ACTOR, ACTOR] for job_id in jobs)
    assert cli.posting_removals(store.path)['would_remove'] == 2


def test_other_removals_stay_while_the_switch_is_off(tmp_path, monkeypatch):
    monkeypatch.delenv(SWITCH, raising=False)
    store = seed(tmp_path, [GH + '1'])
    run_once(store, {api(1): {'content': POSTING}})
    board = Board(store)
    job = board.list()['jobs'][0]
    evidence = [{'url': job['apply_url'], 'quote': job['title'], 'observed_at': '2026-11-13T00:00:00Z'}]
    board.review(job['id'], 'newgrad', 'trash', 'manual', 'Owner removal', evidence, job['fingerprint'],
                 job['review_version'] or 0, 'owner-remove', actor='web-owner')
    with store.connect(True) as c:
        assert posting_requirements.apply(c, FACTS) == {'removed': 0, 'reopened': 0}
    assert reviews(store)[job['id']]['state'] == 'trash'


@pytest.mark.parametrize('requirement,confirmation,confidence', [
    (('requirement', 0.45), 'requirement', 0.45), (('no_requirement', 0.95), 'no_requirement', 0.95)])
def test_the_preview_lists_quotes_below_the_threshold_as_kept(tmp_path, monkeypatch, requirement, confirmation, confidence):
    monkeypatch.delenv(SWITCH, raising=False)
    store = seed(tmp_path, [GH + '1'])
    run_once(store, {api(1): {'content': POSTING}}, requirement=requirement)
    with store.connect(read_only=True) as c:
        preview = posting_requirements.preview(c, FACTS)
    assert preview['would_remove'] == 0
    assert [(r['confirmation'], r['confidence'], r['would_remove']) for r in preview['roles']] == [(confirmation, confidence, False)]
    # A quote not confirmed yet is listed without a confidence.
    with store.connect(True) as c:
        c.execute('DELETE FROM decisions WHERE judgment=?', (JUDGMENT,))
    with store.connect(read_only=True) as c:
        preview = posting_requirements.preview(c, FACTS)
    assert preview['not_confirmed_yet'] == 1 and preview['roles'][0]['confidence'] is None


def test_the_command_prints_the_preview_without_writing(tmp_path, monkeypatch, capsys):
    monkeypatch.delenv(SWITCH, raising=False)
    store = seed(tmp_path, [GH + '1'])
    run_once(store, {api(1): {'content': POSTING}})
    before = dump(store)
    monkeypatch.setattr(sys, 'argv', ['jobs-radar', '--db', str(store.path), 'posting-removals'])
    cli.main()
    printed = json.loads(capsys.readouterr().out)
    assert printed['would_remove'] == 1 and printed['roles'][0]['quote'] == NO_VISA
    assert dump(store) == before
