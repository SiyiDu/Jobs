import json

import httpx
import pytest

from jobs_radar.board import Board
from jobs_radar.job_details import MIN_POSTING, POLICY, PROMPT, checked_facts, failure, plain_text, posting_request, run
from jobs_radar.luna_screening import ScreeningError
from jobs_radar.role_families import DESCRIPTIONS
from jobs_radar.store import Store
from test_store import observation

UUID = '11111111-2222-3333-4444-555555555555'
POSTING = ('We build payments software. Visa sponsorship is not available for this role. '
           'Requires 4 years of full-time software experience. Base pay is $80,000 - $95,000 per year. '
           'You will design backend services. ' + 'Additional detail about the team and its mission. ' * 8)


def item(**values):
    return {'sponsorship': 'unstated', 'sponsorship_quote': '', 'min_years_bachelors': None, 'min_years_quote': '',
            'early_career': False, 'early_career_quote': '', 'primary_work': 'unknown', 'primary_work_quote': '',
            'salary_min': None, 'salary_max': None, 'salary_period': 'unstated', 'salary_quote': '', 'company_quote': '', **values}


@pytest.mark.parametrize('url,ats,api', [
    ('https://job-boards.greenhouse.io/acme/jobs/123', 'greenhouse', 'https://boards-api.greenhouse.io/v1/boards/acme/jobs/123?content=true'),
    ('https://boards.greenhouse.io/acme/jobs/123?gh_src=x', 'greenhouse', 'https://boards-api.greenhouse.io/v1/boards/acme/jobs/123?content=true'),
    (f'https://jobs.lever.co/acme/{UUID}/apply', 'lever', f'https://api.lever.co/v0/postings/acme/{UUID}'),
    (f'https://jobs.ashbyhq.com/acme/{UUID}', 'ashby', 'https://api.ashbyhq.com/posting-api/job-board/acme'),
    ('https://jobs.smartrecruiters.com/Acme/744000-software-engineer', 'smartrecruiters', 'https://api.smartrecruiters.com/v1/companies/Acme/postings/744000'),
    ('https://acme.wd5.myworkdayjobs.com/en-US/External/job/Austin/Engineer_R1', 'workday', 'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External/job/Austin/Engineer_R1'),
])
def test_feed_urls_map_to_public_posting_apis(url, ats, api):
    assert posting_request(url)[:2] == (ats, api)


@pytest.mark.parametrize('url', [
    'http://boards.greenhouse.io/acme/jobs/123', 'https://user:pw@boards.greenhouse.io/acme/jobs/123',
    'https://evil.example/boards.greenhouse.io/acme/jobs/123', 'https://job-boards.greenhouse.io/../jobs/123',
    'https://job-boards.greenhouse.io/acme/jobs/not-a-number', 'https://jobs.lever.co/acme/short',
    'https://greenhouse.io.evil.example/acme/jobs/123', 'https://careers.example.com/job/1', '', None,
])
def test_only_fixed_ats_hosts_and_exact_identifiers_are_read(url):
    assert posting_request(url) is None


def test_html_postings_become_plain_text():
    assert plain_text('&lt;p&gt;Build&amp;nbsp;APIs&lt;/p&gt;<ul><li>Go</li></ul>') == 'Build APIs\n Go'


def test_facts_keep_only_what_the_posting_quotes():
    facts = checked_facts(item(
        sponsorship='no_sponsorship', sponsorship_quote='Visa  sponsorship is NOT available',
        min_years_bachelors=4, min_years_quote='Requires 4 years of full-time software experience',
        primary_work='software', primary_work_quote='design backend services',
        salary_min=80000, salary_max=95000, salary_period='year', salary_quote='$80,000 - $95,000'), POSTING)
    assert facts['sponsorship'] == 'no_sponsorship' and facts['min_years'] == 4
    assert facts['primary_work'] == 'software' and facts['salary_max'] == 95000


def test_a_posting_and_its_title_read_each_kind_of_work_the_same_way():
    # A quantitative developer is software in the title judgment; the posting
    # reader once had its own narrower wording and called such roles quant.
    for family, text in DESCRIPTIONS.items():
        if family != 'unknown': assert f'- {family}: {text}' in PROMPT
    assert 'quantitative developers and trading-systems engineers' in PROMPT
    assert 'describe where the work happens' in PROMPT


def test_a_posting_that_builds_products_on_ai_models_is_read_as_software_work():
    # Agent and LLM-application roles were read as ai_ml and sank to tier 3. The
    # posting shows which side of that line a role is on; its title does not, so
    # the title judgment keeps its wording and its stored answers.
    assert 'agents, LLM applications and AI features, is software work' in PROMPT
    assert 'ai_ml is training, evaluating or researching the models themselves' in PROMPT
    assert 'agents' not in DESCRIPTIONS['software'] + DESCRIPTIONS['ai_ml']


def test_uncited_facts_are_unstated_so_a_mistake_cannot_lower_a_role():
    facts = checked_facts(item(
        sponsorship='no_sponsorship', sponsorship_quote='We never sponsor anyone',
        min_years_bachelors=5, min_years_quote='5 years required', early_career=True, early_career_quote='new graduates welcome',
        primary_work='data_engineering', primary_work_quote='own the warehouse'), POSTING)
    assert facts['sponsorship'] == 'unstated' and not facts['sponsorship_quote']
    assert facts['min_years'] is None and facts['early_career'] is False and facts['primary_work'] == 'unknown'


@pytest.mark.parametrize('low,high,period,quote', [
    (None, 95, 'year', '$80,000 - $95,000'),          # Thousands read as whole dollars.
    (80000, 90000, 'year', '$80,000 - $95,000'),      # Amount differs from the quote.
    (95000, 80000, 'year', '$80,000 - $95,000'),      # Reversed range.
    (None, None, 'year', '$80,000 - $95,000'),        # No amount.
    (80000, 95000, 'unstated', '$80,000 - $95,000'),  # Period says there is no pay.
    (80000, 95000, 'year', '$70,000 - $95,000'),      # Quote is not in the posting.
])
def test_unreliable_salary_is_unstated(low, high, period, quote):
    facts = checked_facts(item(salary_min=low, salary_max=high, salary_period=period, salary_quote=quote), POSTING)
    assert facts['salary_period'] == 'unstated' and facts['salary_max'] is None


def test_thousands_shorthand_is_accepted():
    posting = POSTING + ' Pay: $120k to $150K.'
    facts = checked_facts(item(salary_min=120000, salary_max=150000, salary_period='year', salary_quote='$120k to $150K'), posting)
    assert facts['salary_min'] == 120000 and facts['salary_max'] == 150000


def test_monthly_pay_keeps_its_own_period():
    posting = POSTING + ' Interns earn $10,000 - $12,000 per month.'
    facts = checked_facts(item(salary_min=10000, salary_max=12000, salary_period='month', salary_quote='$10,000 - $12,000 per month'), posting)
    assert facts['salary_period'] == 'month' and facts['salary_max'] == 12000


def seed(tmp_path, urls):
    store = Store(tmp_path / 'details.sqlite')
    store.ingest('simplify:newgrad', [{**observation(url=url), 'source_id': str(i), 'title': 'Software Engineer, New Grad',
                                       'source_url': url} for i, url in enumerate(urls)], 'seed', scoped_only=True)
    return store


GH = 'https://job-boards.greenhouse.io/acme/jobs/'
ASHBY = f'https://jobs.ashbyhq.com/acme/{UUID}'


def client_for(routes, calls=None):
    def handler(request):
        if calls is not None: calls.append(str(request.url))
        reply = routes.get(str(request.url))
        if isinstance(reply, int): return httpx.Response(reply)
        if reply is None: return httpx.Response(404)
        return httpx.Response(200, json=reply)
    return httpx.Client(transport=httpx.MockTransport(handler))


def model_for(reply=None, calls=None, refused=None, level='new_grad', direction='enterprise_software', judged=None,
              requirement=('no_requirement', 0.99), family='software'):
    def answer(question):
        offered = {choice['value'] for choice in question['choices']}
        if 'new_grad' in offered: return level, 0.99
        if 'software' in offered: return family, 0.99
        if 'requirement' in offered: return requirement
        return direction, 0.99

    def handler(request):
        if request.url.path.endswith('/decisions'):
            # Every seeded title is a new-grad software title, every company an
            # enterprise software company and every sponsorship quote unconfirmed
            # unless a test says otherwise.
            questions = json.loads(request.content)['questions']
            if judged is not None: judged.extend(q['instructions'] for q in questions)
            return httpx.Response(200, json={'answers': [
                {'type': 'choice', 'name': q['name'], 'choice': answer(q)[0], 'confidence': answer(q)[1]}
                for q in questions]})
        rows = json.loads(json.loads(request.content)['input'])
        if calls is not None: calls.append(rows)
        if refused and any(refused in r['posting'] for r in rows):
            return httpx.Response(200, json={'status': 'incomplete', 'incomplete_details': {'reason': 'content_filter'}})
        jobs = {r['id']: (reply or item()) for r in rows}
        return httpx.Response(200, json={'status': 'completed', 'usage': {'input_tokens': 1},
                                         'output': [{'content': [{'type': 'output_text', 'text': json.dumps({'jobs': jobs})}]}]})
    return httpx.Client(transport=httpx.MockTransport(handler))


def api(job): return f'https://boards-api.greenhouse.io/v1/boards/acme/jobs/{job}?content=true'


def details(store):
    with store.connect() as c:
        return {r['url']: r for r in c.execute('SELECT * FROM job_details')}


def test_each_posting_is_read_once_and_cited_facts_rank_the_role(tmp_path):
    store = seed(tmp_path, [GH + '1', GH + '2', 'https://careers.example.com/job/3'])
    fetches, prompts = [], []
    routes = {api(1): {'content': POSTING}, api(2): 503}
    reply = item(sponsorship='no_sponsorship', sponsorship_quote='Visa sponsorship is not available')
    with client_for(routes, fetches) as web, model_for(reply, prompts) as ai:
        result = run(store, client=web, model_client=ai)
    assert result['fetched'] == {'ok': 1, 'unsupported': 1, 'missing': 0, 'error': 1} and result['extracted'] == 1
    assert prompts[0][0]['title'] == 'Software Engineer, New Grad' and prompts[0][0]['posting'] == POSTING.strip()
    saved = details(store)
    assert saved[GH + '1']['status'] == 'ok' and saved[GH + '1']['facts_policy'] == POLICY
    assert saved[GH + '2']['status'] == 'error' and saved['https://careers.example.com/job/3']['status'] == 'unsupported'
    board = Board(store)
    listing = board.list()
    assert listing['total'] == 3 and 'not_recommended' not in listing
    cautioned = next(row for row in listing['jobs'] if row['apply_url'] == GH + '1')
    assert cautioned['tier'] == 3 and cautioned['tier_reasons'][0]['quote'] == 'Visa sponsorship is not available'
    assert [row['tier'] for row in listing['jobs']] == [2, 2, 3]
    fetches.clear(); prompts.clear()
    with client_for(routes, fetches) as web, model_for(reply, prompts) as ai:
        again = run(store, client=web, model_client=ai)
    assert fetches == [] and prompts == [] and again['extracted'] == 0


def test_a_company_is_judged_after_its_postings_with_their_quoted_description(tmp_path):
    store = seed(tmp_path, [GH + '1'])
    reply = item(company_quote='We build payments software.')
    judged = []
    with client_for({api(1): {'content': POSTING}}) as web, model_for(reply, direction='fintech_payments', judged=judged) as ai:
        result = run(store, client=web, model_client=ai)
    assert result['companies'] == 1
    assert judged[-1].startswith('Company name: "Test Employer". Its own description') and '"We build payments software."' in judged[-1]
    assert json.loads(details(store)[GH + '1']['facts'])['company_quote'] == 'We build payments software.'
    row = Board(store).list()['jobs'][0]
    assert row['tier'] == 1 and row['company_direction']['label'] == '金融科技或支付'


def test_an_uncited_company_description_is_not_kept():
    assert checked_facts(item(company_quote='We sell shoes.'), POSTING)['company_quote'] == ''
    assert checked_facts(item(company_quote='We build payments software.'), POSTING)['company_quote'] == 'We build payments software.'


def test_postings_do_not_change_source_fingerprints_or_screening(tmp_path):
    store = seed(tmp_path, [GH + '1'])
    before = Board(store)._rows('newgrad')[0]['fingerprint']
    with client_for({api(1): {'content': POSTING}}) as web, model_for() as ai:
        run(store, client=web, model_client=ai)
    row = Board(store)._rows('newgrad')[0]
    assert row['fingerprint'] == before and row['screening'] == 'pending'


def test_failed_reads_retry_later_with_a_limit_and_gone_postings_stop(tmp_path):
    store = seed(tmp_path, [GH + '1', GH + '2'])
    routes = {api(1): 500, api(2): 404}
    fetches = []
    with client_for(routes, fetches) as web, model_for() as ai:
        run(store, client=web, model_client=ai)
        assert len(fetches) == 2
        fetches.clear()
        run(store, client=web, model_client=ai)
        assert fetches == []  # Too soon to retry; gone postings stay gone.
        for attempts, expected in ((1, [api(1)]), (3, [])):
            with store.connect(True) as c:
                c.execute("UPDATE job_details SET fetched_at=0,attempts=? WHERE status='error'", (attempts,))
            fetches.clear()
            run(store, client=web, model_client=ai)
            assert fetches == expected
    assert details(store)[GH + '2']['status'] == 'missing'


def test_short_postings_count_as_missing_and_stay_ranked_by_title(tmp_path):
    store = seed(tmp_path, [GH + '1'])
    with client_for({api(1): {'content': 'x' * (MIN_POSTING - 1)}}) as web, model_for() as ai:
        assert run(store, client=web, model_client=ai)['extracted'] == 0
    row = Board(store).list()['jobs'][0]
    assert details(store)[GH + '1']['status'] == 'missing' and row['tier'] == 2 and row['salary'] is None


def test_one_ashby_board_response_serves_every_posting(tmp_path):
    other = '99999999-2222-3333-4444-555555555555'
    store = seed(tmp_path, [ASHBY, f'https://jobs.ashbyhq.com/acme/{other}'])
    board = {'jobs': [{'id': UUID, 'descriptionPlain': POSTING}, {'id': other, 'descriptionHtml': POSTING}]}
    fetches = []
    with client_for({'https://api.ashbyhq.com/posting-api/job-board/acme': board}, fetches) as web, model_for() as ai:
        assert run(store, client=web, model_client=ai)['fetched']['ok'] == 2
    assert len(fetches) == 1


def test_processed_and_removed_jobs_are_not_read(tmp_path):
    store = seed(tmp_path, [GH + '1', GH + '2'])
    board = Board(store)
    first, second = board._rows('newgrad')
    board.mark_submitted(first['id'], 0, key='details-submit')
    board.review(second['id'], 'newgrad', 'trash', 'manual', 'Owner removal', [
        {'url': second['apply_url'], 'quote': second['title'], 'observed_at': '2026-11-08T00:00:00Z'}],
        second['fingerprint'], 0, 'details-remove', actor='web-owner')
    fetches = []
    with client_for({}, fetches) as web, model_for() as ai:
        assert run(store, client=web, model_client=ai)['fetched'] == {'ok': 0, 'unsupported': 0, 'missing': 0, 'error': 0}
    assert fetches == []


def test_provider_failure_keeps_postings_for_the_next_run_and_releases_the_lock(tmp_path):
    store = seed(tmp_path, [GH + '1'])
    failing = httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(429, json={'error': {'code': 'rate_limit_exceeded'}})))
    with client_for({api(1): {'content': POSTING}}) as web, failing:
        with pytest.raises(ScreeningError):
            run(store, client=web, model_client=failing)
    with store.connect() as c:
        assert not c.execute("SELECT 1 FROM locks WHERE name='job-details'").fetchone()
    assert details(store)[GH + '1']['facts'] is None
    with client_for({}) as web, model_for() as ai:
        assert run(store, client=web, model_client=ai)['extracted'] == 1


def test_changed_extraction_rules_reread_stored_postings_without_fetching(tmp_path):
    store = seed(tmp_path, [GH + '1'])
    with client_for({api(1): {'content': POSTING}}) as web, model_for() as ai:
        run(store, client=web, model_client=ai)
    with store.connect(True) as c:
        c.execute("UPDATE job_details SET facts_policy='older'")
    fetches = []
    with client_for({}, fetches) as web, model_for() as ai:
        assert run(store, client=web, model_client=ai)['extracted'] == 1
    assert fetches == []


def test_active_lock_stops_a_second_run(tmp_path):
    store = seed(tmp_path, [GH + '1'])
    with store.connect(True) as c:
        c.execute("INSERT INTO locks VALUES('job-details','other',9999999999)")
    assert run(store, client=httpx.Client(), model_client=httpx.Client()) == {'details': 'already_running'}


def test_owner_keep_clears_the_cautions_of_a_tier_three_role(tmp_path):
    store = seed(tmp_path, [GH + '1'])
    reply = item(sponsorship='no_sponsorship', sponsorship_quote='Visa sponsorship is not available')
    with client_for({api(1): {'content': POSTING}}) as web, model_for(reply) as ai:
        run(store, client=web, model_client=ai)
    board = Board(store)
    job = board.list()['jobs'][0]
    assert job['tier'] == 3 and job['tier_reasons'][0]['label'] == 'JD 写明不担保'
    board.review(job['id'], 'newgrad', 'keep', 'eligible', 'Automatic keep', [], job['fingerprint'], job['review_version'], 'automatic-keep-2')
    assert board.list()['jobs'][0]['tier'] == 3
    job = board.list()['jobs'][0]
    board.review(job['id'], 'newgrad', 'keep', 'owner_restore', 'Owner kept', [], job['fingerprint'], job['review_version'], 'owner-keep-1', actor='web-owner')
    kept = board.list()
    assert kept['total'] == 1 and kept['jobs'][0]['tier'] == 2 and kept['jobs'][0]['tier_reasons'] == []


def test_a_started_role_with_a_caution_keeps_its_rank_and_shows_the_caution(tmp_path):
    store = seed(tmp_path, [GH + '1', GH + '2'])
    reply = item(sponsorship='no_sponsorship', sponsorship_quote='Visa sponsorship is not available')
    with client_for({api(1): {'content': POSTING}, api(2): 404}) as web, model_for(reply) as ai:
        run(store, client=web, model_client=ai)
    board = Board(store)
    job = next(row for row in board.list()['jobs'] if row['tier'] == 3)
    board.mark_submitted(job['id'], 0, key='started-submit')
    assert board.list(status='submitted')['total'] == 1
    board.undo_submitted(job['id'], 1, key='started-undo')
    listing = board.list(status='unsubmitted')
    assert listing['total'] == 2
    started = next(row for row in listing['jobs'] if row['id'] == job['id'])
    assert started['tier'] == 2 and started['tier_reasons'][0]['label'] == 'JD 写明不担保'


def test_an_unread_posting_is_read_again_when_its_apply_url_changes(tmp_path):
    store = seed(tmp_path, ['https://careers.example.com/job/1', GH + '2'])
    fetches = []
    with client_for({api(1): {'content': POSTING}, api(2): {'content': POSTING}}, fetches) as web, model_for() as ai:
        run(store, client=web, model_client=ai)
        assert fetches == [api(2)]
        with store.connect(True) as c:
            c.execute("UPDATE job_details SET attempts=3 WHERE status='unsupported'")
            c.execute("UPDATE board_jobs SET payload=json_set(payload,'$.apply_url',?) WHERE json_extract(payload,'$.apply_url')=?",
                      (GH + '1', 'https://careers.example.com/job/1'))
            c.execute("UPDATE board_jobs SET payload=json_set(payload,'$.apply_url',?) WHERE json_extract(payload,'$.apply_url')=?",
                      (GH + '3', GH + '2'))
        fetches.clear()
        assert run(store, client=web, model_client=ai)['fetched']['ok'] == 1
    # A posting already read keeps its text when the link changes.
    assert fetches == [api(1)]
    saved = details(store)
    assert saved[GH + '1']['status'] == 'ok' and saved[GH + '1']['attempts'] == 1 and saved[GH + '1']['facts_policy'] == POLICY
    assert saved[GH + '2']['status'] == 'ok'


def test_a_posting_the_model_cannot_read_does_not_hold_back_the_others(tmp_path):
    store = seed(tmp_path, [GH + '1', GH + '2', GH + '3'])
    routes = {api(1): {'content': POSTING}, api(2): {'content': 'UNREADABLE ' + POSTING}, api(3): {'content': POSTING}}
    prompts = []
    with client_for(routes) as web, model_for(calls=prompts, refused='UNREADABLE') as ai:
        result = run(store, client=web, model_client=ai)
        assert result['extracted'] == 2 and result['unreadable'] == 1
        assert [len(rows) for rows in prompts] == [3, 1, 1, 1]
        prompts.clear()
        assert run(store, client=web, model_client=ai)['extracted'] == 0 and prompts == []
    saved = details(store)
    assert saved[GH + '2']['facts'] is None and saved[GH + '2']['facts_policy'] == POLICY
    assert json.loads(saved[GH + '1']['facts'])['sponsorship'] == 'unstated' and saved[GH + '3']['facts']
    assert Board(store).list()['total'] == 3


def test_posting_text_is_released_when_a_role_closes_and_read_again_when_it_reopens(tmp_path):
    store = seed(tmp_path, [GH + '1', GH + '2'])
    routes = {api(1): {'content': POSTING}, api(2): {'content': POSTING}}
    fetches, prompts = [], []
    board = Board(store)
    with client_for(routes, fetches) as web, model_for(calls=prompts) as ai:
        run(store, client=web, model_client=ai)
        first, second = board._rows('newgrad')
        board.mark_submitted(first['id'], 0, key='release-submit')
        evidence = [{'url': second['apply_url'], 'quote': second['title'], 'observed_at': '2026-11-09T00:00:00Z'}]
        board.review(second['id'], 'newgrad', 'trash', 'manual', 'Owner removal', evidence, second['fingerprint'], 0, 'release-remove', actor='web-owner')
        fetches.clear(); prompts.clear()
        run(store, client=web, model_client=ai)
        closed = details(store)
        assert all(row['text'] == '' and row['facts'] and row['status'] == 'ok' for row in closed.values())
        assert fetches == [] and prompts == []
        board.review(second['id'], 'newgrad', 'restore', 'manual', 'Owner restore', evidence, second['fingerprint'], 1, 'release-restore', actor='web-owner')
        run(store, client=web, model_client=ai)
    reopened = details(store)
    assert fetches == [second['apply_url'].replace(GH, 'https://boards-api.greenhouse.io/v1/boards/acme/jobs/') + '?content=true']
    assert reopened[second['apply_url']]['text'] == POSTING.strip() and reopened[first['apply_url']]['text'] == ''
    assert prompts == []  # Facts read under the current rules are kept.


def test_a_failed_run_is_reported_under_its_own_name():
    assert failure(ScreeningError('provider_http', http_status=503)) == {
        'details': 'failed', 'error_type': 'ValueError', 'error_code': 'provider_http', 'stage': 'provider', 'http_status': 503}
