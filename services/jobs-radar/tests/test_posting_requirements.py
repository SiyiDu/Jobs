import json

import pytest

from jobs_radar import posting_requirements
from jobs_radar.board import Board
from jobs_radar.job_details import POLICY as FACTS, run
from jobs_radar.posting_requirements import ACTOR, JUDGMENT, POLICY
from test_job_details import GH, POSTING, api, client_for, details, item, model_for, seed

NO_VISA = 'Visa sponsorship is not available for this role'
CITIZEN = 'Must be a US citizen to be considered for this role'
CITIZEN_POSTING = POSTING.replace(NO_VISA, CITIZEN)
CONFIRMED = ('requirement', 0.97)
NO_VISA_FACTS = item(sponsorship='no_sponsorship', sponsorship_quote=NO_VISA)


@pytest.fixture(autouse=True)
def removal_on(monkeypatch):
    """These tests describe removal while its server switch is on."""
    monkeypatch.setenv(posting_requirements.SWITCH, '1')


def reviews(store):
    with store.connect() as c:
        return {row['job_id']: dict(row) for row in c.execute('SELECT * FROM job_screening')}


def actors(store, job_id):
    with store.connect() as c:
        return [row[0] for row in c.execute("SELECT actor FROM audit WHERE job_id=? AND event='screening' ORDER BY id", (job_id,))]


def passages(judged):
    return [text for text in judged if text.startswith('Passage: ')]


def run_once(store, routes, reply=NO_VISA_FACTS, requirement=CONFIRMED, judged=None):
    with client_for(routes) as web, model_for(reply, judged=judged, requirement=requirement) as ai:
        return run(store, client=web, model_client=ai)


def test_a_confirmed_requirement_removes_waiting_roles_with_the_reason_and_quote(tmp_path):
    store = seed(tmp_path, [GH + '1', GH + '2'])
    judged = []
    result = run_once(store, {api(1): {'content': POSTING}, api(2): {'content': POSTING}}, judged=judged)
    # One quote shared by both postings is confirmed once, on its own.
    assert passages(judged) == ['Passage: ' + json.dumps(NO_VISA)]
    assert result['requirements'] == 1 and result['removed'] == 2 and result['reopened'] == 0
    board = Board(store)
    assert board.list()['total'] == 0
    trash = board.list(view='trash')['jobs']
    assert len(trash) == 2
    for row in trash:
        review = row['review']
        assert review['reason'] == 'no_sponsorship' and review['detail'] == f'JD 写明不担保：“{NO_VISA}”。已按规则自动删除。'
        assert review['evidence'] == [{'url': row['apply_url'], 'quote': NO_VISA, 'observed_at': review['evidence'][0]['observed_at']}]
        assert actors(store, row['id']) == [ACTOR]
    # A second run asks nothing and removes nothing more.
    judged.clear()
    again = run_once(store, {api(1): {'content': POSTING}, api(2): {'content': POSTING}}, judged=judged)
    assert passages(judged) == [] and again['removed'] == 0 and again['reopened'] == 0


def test_a_citizenship_or_clearance_requirement_is_removed_under_its_own_reason(tmp_path):
    store = seed(tmp_path, [GH + '1'])
    run_once(store, {api(1): {'content': CITIZEN_POSTING}},
             reply=item(sponsorship='citizen_or_clearance', sponsorship_quote=CITIZEN))
    review = next(iter(reviews(store).values()))
    assert review['state'] == 'trash' and review['reason'] == 'citizenship'
    assert review['detail'].startswith('JD 要求公民身份或安全许可：') and CITIZEN in review['detail']


def test_an_unconfirmed_quote_keeps_the_role_in_tier_three_with_its_reason(tmp_path):
    for index, requirement in enumerate((('requirement', posting_requirements.THRESHOLD - 0.01),
                                         ('no_requirement', posting_requirements.THRESHOLD - 0.01))):
        store = seed(tmp_path / str(index), [GH + '1'])
        result = run_once(store, {api(1): {'content': POSTING}}, requirement=requirement)
        assert result['requirements'] == 1 and result['removed'] == 0
        job = Board(store).list()['jobs'][0]
        assert job['tier'] == 3 and job['tier_reasons'] == [{'label': 'JD 写明不担保', 'quote': NO_VISA}]


def test_a_quote_judged_to_state_no_requirement_is_no_caution(tmp_path):
    store = seed(tmp_path, [GH + '1'])
    result = run_once(store, {api(1): {'content': POSTING}}, requirement=('no_requirement', posting_requirements.THRESHOLD))
    assert result['requirements'] == 1 and result['removed'] == 0
    job = Board(store).list()['jobs'][0]
    assert job['tier'] == 2 and job['tier_reasons'] == []


def test_roles_without_stated_facts_are_neither_asked_about_nor_removed(tmp_path):
    store = seed(tmp_path, [GH + '1', GH + '2', 'https://careers.example.com/job/3'])
    judged = []
    # Posting 1 states nothing about sponsorship, posting 2 cannot be read and
    # posting 3 is on an unsupported host.
    result = run_once(store, {api(1): {'content': POSTING}, api(2): 503}, reply=item(), judged=judged)
    assert passages(judged) == [] and result['removed'] == 0
    listing = Board(store).list()
    assert listing['total'] == 3 and all(row['tier'] == 2 and row['tier_reasons'] == [] for row in listing['jobs'])


def test_kept_and_started_roles_are_never_removed(tmp_path):
    store = seed(tmp_path, [GH + '1', GH + '2', GH + '3'])
    routes = {api(1): {'content': POSTING}, api(2): {'content': POSTING}, api(3): {'content': POSTING}}
    # Facts first, confirmation unavailable, so nothing is removed yet.
    run_once(store, routes, requirement=('no_requirement', 0.99))
    board = Board(store)
    kept, started, waiting = sorted(board._rows('newgrad'), key=lambda row: row['apply_url'])
    board.review(kept['id'], 'newgrad', 'keep', 'owner_restore', 'Owner kept', [], kept['fingerprint'],
                 kept['review_version'] or 0, 'requirement-keep', actor='web-owner')
    board.mark_submitted(started['id'], 0, key='requirement-submit')
    board.undo_submitted(started['id'], 1, key='requirement-undo')
    with store.connect(True) as c:
        c.execute('DELETE FROM decisions WHERE judgment=?', (JUDGMENT,))
    assert run_once(store, routes)['removed'] == 1
    saved = reviews(store)
    assert saved[waiting['id']]['state'] == 'trash'
    assert saved[kept['id']]['state'] == 'keep' and saved[kept['id']]['manual_keep'] == 1
    assert started['id'] not in saved or saved[started['id']]['state'] != 'trash'


def test_an_owner_restore_keeps_the_role_and_it_is_not_removed_again(tmp_path):
    store = seed(tmp_path, [GH + '1'])
    routes = {api(1): {'content': POSTING}}
    run_once(store, routes)
    board = Board(store)
    removed = board.list(view='trash')['jobs'][0]
    board.review(removed['id'], 'newgrad', 'restore', 'no_sponsorship', 'Owner restore', removed['review']['evidence'],
                 removed['fingerprint'], removed['review']['version'], 'requirement-restore', actor='web-owner')
    assert run_once(store, routes)['removed'] == 0
    job = board.list()['jobs'][0]
    assert job['id'] == removed['id'] and job['tier_reasons'] == []


def test_a_removal_is_reopened_when_the_confirmation_no_longer_supports_it(tmp_path):
    store = seed(tmp_path, [GH + '1'])
    routes = {api(1): {'content': POSTING}}
    run_once(store, routes)
    job_id = next(iter(reviews(store)))
    # The confirmation is judged again, for example under changed wording.
    with store.connect(True) as c:
        c.execute('DELETE FROM decisions WHERE judgment=?', (JUDGMENT,))
    judged = []
    result = run_once(store, routes, requirement=('requirement', posting_requirements.THRESHOLD - 0.01), judged=judged)
    assert passages(judged) == ['Passage: ' + json.dumps(NO_VISA)]
    assert result['reopened'] == 1 and result['removed'] == 0
    review = reviews(store)[job_id]
    assert review['state'] == 'pending' and review['reason'] == '' and review['evidence'] == '[]'
    assert actors(store, job_id) == [ACTOR, ACTOR]
    job = Board(store).list()['jobs'][0]
    assert job['tier'] == 3 and job['tier_reasons'][0]['quote'] == NO_VISA


def test_a_removal_is_reopened_when_the_role_changes_source_and_its_new_posting_is_read_again(tmp_path):
    store = seed(tmp_path, [GH + '1'])
    run_once(store, {api(1): {'content': POSTING}})
    job_id = next(iter(reviews(store)))
    with store.connect(True) as c:
        c.execute("UPDATE board_jobs SET payload=json_set(payload,'$.apply_url',?)", (GH + '9',))
    prompts = []
    with client_for({api(9): {'content': POSTING.replace(NO_VISA, 'We sponsor visas for this role')}}) as web, \
            model_for(item(), calls=prompts, requirement=CONFIRMED) as ai:
        reopened = run(store, client=web, model_client=ai)
        # The next run reads the new posting and extracts its facts again.
        read = run(store, client=web, model_client=ai)
    assert reopened['reopened'] == 1 and reopened['removed'] == 0 and reopened['fetched']['ok'] == 0
    assert read['fetched']['ok'] == 1 and read['extracted'] == 1 and len(prompts) == 1 and read['removed'] == 0
    saved = details(store)[GH + '9']
    assert saved['facts_policy'] == FACTS and json.loads(saved['facts'])['sponsorship'] == 'unstated'
    assert reviews(store)[job_id]['state'] == 'keep'
    assert actors(store, job_id)[-1] == posting_requirements.SCREEN_ACTOR


def test_other_removals_are_left_alone(tmp_path):
    store = seed(tmp_path, [GH + '1'])
    run_once(store, {api(1): {'content': POSTING}}, reply=item())
    board = Board(store)
    job = board.list()['jobs'][0]
    evidence = [{'url': job['apply_url'], 'quote': job['title'], 'observed_at': '2026-11-13T00:00:00Z'}]
    board.review(job['id'], 'newgrad', 'trash', 'manual', 'Owner removal', evidence, job['fingerprint'],
                 job['review_version'] or 0, 'owner-remove', actor='web-owner')
    with store.connect(True) as c:
        assert posting_requirements.apply(c, FACTS) == {'removed': 0, 'reopened': 0}
    assert reviews(store)[job['id']]['reason'] == 'manual'


def test_the_confirmation_policy_covers_its_wording():
    assert len(POLICY) == 16 and set(posting_requirements.CHOICES) == {'requirement', 'no_requirement'}
    # US-person status required under export-control rules, refused student work
    # authorization and a role marked as offering no sponsorship each rule out a
    # candidate who needs sponsorship; plain work authorization leaves it open.
    requirement, other = posting_requirements.CHOICES['requirement'], posting_requirements.CHOICES['no_requirement']
    assert 'US-person status (including under export-control rules such as ITAR or EAR)' in requirement
    assert 'student work authorization such as CPT or OPT is not accepted' in requirement
    assert 'marks the role as offering no sponsorship' in requirement and 'now and in the future' in requirement
    assert 'leaving open who can be hired' in other and 'such as being authorized to work in the US' in other
    assert posting_requirements.REASONS == {'no_sponsorship': 'no_sponsorship', 'citizen_or_clearance': 'citizenship'}


def test_changed_success_url_is_reread_and_same_extraction_excludes_doctorate(tmp_path):
    store = seed(tmp_path, [GH + '1'])
    quote = 'Currently enrolled in a Doctorate degree program'
    reply = item(exclusion='phd', exclusion_quote=quote)
    assert run_once(store, {api(1): {'content': POSTING}}, reply)['removed'] == 0
    with store.connect(True) as c:
        c.execute("UPDATE board_jobs SET payload=json_set(payload,'$.apply_url',?)", (GH + '2',))
    calls = []
    with client_for({api(2): {'content': POSTING + quote}}) as web, model_for(reply, calls=calls) as ai:
        assert run(store, client=web, model_client=ai)['removed'] == 1
    assert len(calls) == 1
    review = next(iter(reviews(store).values()))
    assert review['reason'] == 'phd' and json.loads(review['evidence'])[0]['url'] == GH + '2'


def test_screen_work_only_when_supported_and_unprotected(tmp_path):
    store = seed(tmp_path, [GH + '1', GH + '2'])
    with store.connect(True) as c:
        c.execute("UPDATE applications SET version=1 WHERE job_id=(SELECT job_id FROM board_jobs LIMIT 1)")
    quote = 'Provide technical support and resolve help desk tickets'
    reply = item(exclusion='off_target_role', exclusion_quote=quote, primary_work='qa_ops_support', primary_work_quote=quote)
    assert run_once(store, {api(i): {'content': POSTING + quote} for i in [1,2]}, reply)['removed'] == 1
    assert next(iter(reviews(store).values()))['reason'] == 'off_target_role'


def test_ats_alias_requires_same_reader_and_posting_key():
    from jobs_radar.posting_request import same_posting
    from test_job_details import ASHBY
    assert same_posting(ASHBY, ASHBY + '/application')
    assert not same_posting(ASHBY, ASHBY[:-1] + '2')
    assert not same_posting('http://unknown/1', 'http://unknown/2')


def test_required_doctoral_enrollment_when_extraction_missed_it(tmp_path):
    heading = 'Required Qualifications Currently enrolled in a Doctorate Degree program'
    store = seed(tmp_path, [GH + '1'])
    assert run_once(store, {api(1): {'content': POSTING + heading}}, reply=item())['removed'] == 1
    assert posting_requirements.required_doctorate(heading + ' in Computer Science or a related technical discipline')
    assert not posting_requirements.required_doctorate(heading.replace('Required', 'Preferred'))
    assert not posting_requirements.required_doctorate(heading + ' or equivalent work experience')
    assert not posting_requirements.required_doctorate(heading + " or a Master's program")
