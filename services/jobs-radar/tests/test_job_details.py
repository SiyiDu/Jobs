import json
import socket
import time

import httpcore
import httpx
import pytest

from jobs_radar import job_details
from jobs_radar.board import Board
from jobs_radar.job_details import (POLICY, PROMPT, READERS, checked_facts, failure, plain_text,
                                    posting_request, public_addresses, public_client, run, wait_seconds)
from jobs_radar.luna_provider import ScreeningError
from jobs_radar.role_families import DESCRIPTIONS
from jobs_radar.store import Store
from test_store import observation

UUID = '11111111-2222-3333-4444-555555555555'
ORACLE_API = ('https://acme.fa.us2.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails'
              '?expand=all&onlyData=true&finder=ById;Id=%221234%22,siteNumber=CX_1')
ICIMS_PAGE = 'https://careers-acme.icims.com/jobs/2729/job?in_iframe=1'
AMAZON_PAGE = 'https://www.amazon.jobs/en/jobs/10529546'
APPLE_PAGE = 'https://jobs.apple.com/en-us/details/200674218-0157'
ULTIPRO = 'https://recruiting.ultipro.com/ACME1/JobBoard/c06ddd6c-8fd2/OpportunityDetail?opportunityId=2225e962'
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
    ('https://acme.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/1234/apply', 'oracle', ORACLE_API),
    ('https://apply.workable.com/acme/j/ABC123DEF0/apply', 'workable', 'https://apply.workable.com/api/v2/accounts/acme/jobs/ABC123DEF0'),
    ('https://apply.careers.microsoft.com/careers/job/1970393556986145', 'eightfold',
     'https://apply.careers.microsoft.com/api/apply/v2/jobs/1970393556986145?domain=microsoft.com'),
    ('https://careers-acme.icims.com/jobs/2729/strategic-finance-%26-ai-analyst/job?mobile=true', 'icims', ICIMS_PAGE),
    ('https://www.amazon.jobs/jobs/10529546/apply', 'amazon', AMAZON_PAGE),
    ('https://www.amazon.jobs/en/jobs/10529546/software-development-engineer', 'amazon', AMAZON_PAGE),
    ('https://lifeattiktok.com/search/7681779180341709109?spread=X', 'tiktok', 'https://lifeattiktok.com/search/7681779180341709109'),
    ('https://acme.bamboohr.com/careers/85/', 'bamboohr', 'https://acme.bamboohr.com/careers/85/detail'),
    ('https://jobs.apple.com/en-us/details/200674218-0157/software-engineer?team=SFTWR', 'apple', APPLE_PAGE),
    (ULTIPRO + '#top', 'ultipro', ULTIPRO),
    ('https://careers.example.com/job/1?id=2#apply', 'page', 'https://careers.example.com/job/1?id=2'),
])
def test_feed_urls_map_to_public_posting_readers(url, ats, api):
    assert posting_request(url)[:2] == (ats, api)


@pytest.mark.parametrize('url', [
    'https://evil.example/boards.greenhouse.io/acme/jobs/123', 'https://job-boards.greenhouse.io/acme/jobs/not-a-number',
    'https://jobs.lever.co/acme/short', 'https://greenhouse.io.evil.example/acme/jobs/123',
])
def test_ats_apis_read_only_exact_identifiers_on_their_own_hosts(url):
    # Anything else is an ordinary page, read only for its own JobPosting markup.
    assert posting_request(url) == ('page', url, None)


@pytest.mark.parametrize('url', [
    'http://boards.greenhouse.io/acme/jobs/123', 'https://user:pw@boards.greenhouse.io/acme/jobs/123',
    'https://careers.example.com:8443/job/1', 'https://10.0.0.5/job/1', 'https://[::1]/job/1', 'https://localhost/job/1',
    'https://intranet/job/1', 'ftp://careers.example.com/job/1', '', None,
])
def test_pages_are_read_only_over_https_from_named_hosts_without_credentials(url):
    assert posting_request(url) is None


def test_html_postings_become_plain_text():
    assert plain_text('&lt;p&gt;Build&amp;nbsp;APIs&lt;/p&gt;<ul><li>Go</li></ul>') == 'Build APIs\n Go'
    # Some pages escape the posting's HTML twice.
    assert plain_text('&amp;lt;div class=&amp;quot;x&amp;quot;&amp;gt;R&amp;amp;D&amp;lt;/div&amp;gt;') == 'R&D'


def test_facts_keep_only_what_the_posting_quotes():
    facts = checked_facts(item(
        sponsorship='no_sponsorship', sponsorship_quote='Visa  sponsorship is NOT available',
        min_years_bachelors=4, min_years_quote='Requires 4 years of full-time software experience',
        primary_work='software', primary_work_quote='design backend services',
        salary_min=80000, salary_max=95000, salary_period='year', salary_quote='$80,000 - $95,000'), POSTING)
    assert facts['sponsorship'] == 'no_sponsorship' and facts['min_years'] == 4
    assert facts['primary_work'] == 'software' and facts['salary_max'] == 95000


def test_focus_requires_the_same_valid_duty_quote():
    claim = item(primary_work='software', focus='backend', primary_work_quote='design backend services')
    assert checked_facts(claim, POSTING)['focus'] == 'backend'
    assert checked_facts(claim, 'An unrelated employer description')['focus'] == 'unknown'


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
        if callable(reply): return reply(request)
        if isinstance(reply, int): return httpx.Response(reply)
        if isinstance(reply, str): return httpx.Response(200, text=reply, headers={'Content-Type': 'text/html'})
        if reply is None: return httpx.Response(404)
        return httpx.Response(200, json=reply)
    return httpx.Client(transport=httpx.MockTransport(handler))


def model_for(reply=None, calls=None, refused=None, level='new_grad', direction='other', judged=None,
              requirement=('requirement', 0.99), family='software'):
    def answer(question):
        offered = {choice['value'] for choice in question['choices']}
        if 'new_grad' in offered: return level, 0.99
        if 'general' in offered or 'pooled' in offered: return 'unknown', 0.99
        if 'software' in offered: return family, 0.99
        if 'requirement' in offered: return requirement
        return direction, 0.99

    def handler(request):
        if request.url.path.endswith('/decisions'):
            # Every seeded title is a new-grad software title, every company outside
            # the priority industries and every sponsorship quote unconfirmed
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


def test_software_specialties_share_one_tier_across_pages_and_weekly_counts(tmp_path):
    store = seed(tmp_path, [GH + '1', GH + '2'])
    quote = 'design backend services'
    with client_for({api(i): {'content': POSTING} for i in (1,2)}, []) as web, model_for(
            item(primary_work='software', primary_work_quote=quote, focus='backend')) as ai:
        run(store, client=web, model_client=ai)
    with store.connect(True) as c:
        c.execute("""UPDATE job_details SET facts=json_set(facts,'$.focus','frontend') WHERE url=?""", (GH+'1',))
    board = Board(store)
    assert [r['tier'] for r in board.list()['jobs']] == [2, 2]
    jobs = board.list()['jobs']
    assert all(r['analysis'] == '已分析' and r['work_quote'] == quote for r in jobs)
    assert [board.list(page_size=1, page=i)['jobs'][0]['id'] for i in (1,2)] == [r['id'] for r in jobs]
    assert board.list(view='week')['tiers'] == [0,2,0]


def test_each_posting_is_read_once_and_cited_facts_rank_the_role(tmp_path):
    store = seed(tmp_path, [GH + '1', GH + '2', 'https://careers.example.com/job/3'])
    fetches, prompts = [], []
    routes = {api(1): {'content': POSTING}, api(2): 503, 'https://careers.example.com/job/3': '<html><p>Apply now</p></html>'}
    reply = item(sponsorship='no_sponsorship', sponsorship_quote='Visa sponsorship is not available')
    with client_for(routes, fetches) as web, model_for(reply, prompts) as ai:
        result = run(store, client=web, model_client=ai)
    assert result['fetched'] == {'ok': 1, 'unsupported': 1, 'missing': 0, 'error': 1, 'limited': 0} and result['extracted'] == 1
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


def test_a_company_h1b_record_is_looked_up_with_its_direction(tmp_path):
    from test_h1b_records import load
    store = seed(tmp_path, [GH + '1'])
    load(store, 2026, filed={'TEST EMPLOYER, INC.': [{'New Employment Approval': 3}]})
    with client_for({api(1): {'content': POSTING}}) as web, model_for(item()) as ai:
        assert run(store, client=web, model_client=ai)['h1b'] == 1
    assert Board(store).list()['jobs'][0]['company_h1b'] == {
        'employer': 'TEST EMPLOYER, INC.', 'new_hires': 3, 'approvals': 3, 'years': [2026, 2026]}


def test_a_company_is_judged_after_its_postings_with_their_quoted_description(tmp_path):
    store = seed(tmp_path, [GH + '1'])
    reply = item(company_quote='We build payments software.')
    judged = []
    with client_for({api(1): {'content': POSTING}}) as web, model_for(reply, direction='fintech_payments', judged=judged) as ai:
        result = run(store, client=web, model_client=ai)
    assert result['companies'] == 1
    company, = [q for q in judged if q.startswith('Company name:')]
    assert company.startswith('Company name: "Test Employer". Its own description') and '"We build payments software."' in company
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


def test_short_posting_recovers_old_missing_row_and_extracts_its_facts_once(tmp_path):
    store = seed(tmp_path, [GH + '1', GH + '2'])
    with store.connect(True) as c:
        job_id = c.execute("SELECT job_id FROM board_jobs WHERE json_extract(payload,'$.apply_url')=?", (GH + '1',)).fetchone()[0]
        c.execute("INSERT INTO job_details(job_id,url,status,fetched_at,text,reader,facts_policy) VALUES(?,?,'missing',0,'','greenhouse-1',?)",
                  (job_id, GH + '1', POLICY))
    posting = 'Develop Python APIs. Base pay is $110,000 per year. New graduates welcome.'
    reply = item(salary_min=110000, salary_period='year', salary_quote='$110,000 per year')
    fetches = []
    with client_for({api(1): {'content': posting}, api(2): {'content': '<p> </p>'}}, fetches) as web, model_for(reply) as ai:
        result = run(store, client=web, model_client=ai)
        assert result['extracted'] == 1 and result['fetched']['missing'] == 1
        fetches.clear()
        run(store, client=web, model_client=ai)
        assert fetches == []
    saved = details(store)
    assert saved[GH + '1']['status'] == 'ok' and saved[GH + '1']['text'] == posting
    assert json.loads(saved[GH + '1']['facts'])['salary_min'] == 110000
    assert saved[GH + '2']['status'] == 'missing' and saved[GH + '2']['text'] == ''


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
        assert run(store, client=web, model_client=ai)['fetched'] == {'ok': 0, 'unsupported': 0, 'missing': 0, 'error': 0, 'limited': 0}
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
    store = seed(tmp_path, ['http://careers.example.com/job/1', GH + '2'])
    fetches = []
    with client_for({api(1): {'content': POSTING}, api(2): {'content': POSTING}}, fetches) as web, model_for() as ai:
        run(store, client=web, model_client=ai)
        assert fetches == [api(2)]
        with store.connect(True) as c:
            c.execute("UPDATE job_details SET attempts=3 WHERE status='unsupported'")
            c.execute("UPDATE board_jobs SET payload=json_set(payload,'$.apply_url',?) WHERE json_extract(payload,'$.apply_url')=?",
                      (GH + '1', 'http://careers.example.com/job/1'))
            c.execute("UPDATE board_jobs SET payload=json_set(payload,'$.apply_url',?) WHERE json_extract(payload,'$.apply_url')=?",
                      (GH + '3', GH + '2'))
        fetches.clear()
        assert run(store, client=web, model_client=ai)['fetched']['ok'] == 1
    # A changed URL needs fresh evidence even after an earlier success.
    assert sorted(fetches) == sorted([api(1), api(3)])
    saved = details(store)
    assert saved[GH + '1']['status'] == 'ok' and saved[GH + '1']['attempts'] == 1 and saved[GH + '1']['facts_policy'] == POLICY
    assert GH + '2' not in saved and saved[GH + '3']['facts'] is None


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


@pytest.mark.parametrize('failed', [False, True])
def test_reopening_does_not_rank_a_changed_or_unavailable_posting_from_old_duties(tmp_path, failed):
    store = seed(tmp_path, [GH + '1'])
    board = Board(store)
    job = {**observation(url=GH + '1'), 'source_id': '0', 'title': 'Software Engineer, New Grad'}
    with client_for({api(1): {'content': POSTING}}) as web, model_for(item(
            primary_work='software', primary_work_quote='design backend services', focus='backend')) as ai:
        run(store, client=web, model_client=ai)
        assert board.list(view='week')['tiers'] == [0, 1, 0]
        store.ingest('simplify:newgrad', [dict(job, active=False)], 'closed')
        run(store, client=web, model_client=ai)
    store.ingest('simplify:newgrad', [job], 'reopened')
    quote = 'conduct scientific research'
    with client_for({api(1): 503 if failed else {'content': 'You will ' + quote + '.'}}) as web, model_for(item(
            primary_work='ai_ml', primary_work_quote=quote, focus='research')) as ai:
        result = run(store, client=web, model_client=ai)
    current = board.list()['jobs'][0]
    if failed:
        assert current['analysis'] == '待重试' and current['retry_after'] and not current.get('work_quote')
        assert details(store)[GH + '1']['attempts'] == 1
        assert board.list(view='week')['tiers'] == [0, 1, 0]
    else:
        assert result['extracted'] == 1 and current['work_quote'] == quote
        assert board.list(view='week')['tiers'] == [0, 0, 1]


def test_a_failed_run_is_reported_under_its_own_name():
    assert failure(ScreeningError('provider_http', http_status=503)) == {
        'details': 'failed', 'error_type': 'ValueError', 'error_code': 'provider_http', 'stage': 'provider', 'http_status': 503}


WORKDAY = 'https://acme.wd5.myworkdayjobs.com/en-US/External/job/Austin/Engineer_R'
CXS = 'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External/job/Austin/Engineer_R'


def queue(*replies):
    """A route answering each request with the next reply."""
    replies = list(replies)
    return lambda request: replies.pop(0)


def test_a_rate_limited_workday_posting_waits_for_its_host_and_spends_no_attempt(tmp_path):
    # Workday answers some requests with a 429 security check. A posting that met
    # one was stored as an error and dropped after three runs.
    store = seed(tmp_path, [WORKDAY + '1', WORKDAY + '2'])
    posting = {'jobPostingInfo': {'jobDescription': POSTING}}
    limited = httpx.Response(429, headers={'Retry-After': '30'})
    shared = queue(limited, httpx.Response(200, json=posting), httpx.Response(200, json=posting))
    routes = {CXS + '1': shared, CXS + '2': shared}
    slept, fetches = [], []
    with client_for(routes, fetches) as web, model_for() as ai:
        result = run(store, client=web, model_client=ai, sleep=slept.append)
        assert result['fetched'] == {'ok': 1, 'unsupported': 0, 'missing': 0, 'error': 0, 'limited': 1}
        assert len(fetches) == 2 and 29 <= slept[0] <= 30
        assert [row['attempts'] for row in details(store).values()] == [1]
        fetches.clear()
        assert run(store, client=web, model_client=ai, sleep=slept.append)['fetched']['ok'] == 1
    saved = details(store)
    assert len(fetches) == 1 and all(row['status'] == 'ok' and row['attempts'] == 1 for row in saved.values())
    assert {row['reader'] for row in saved.values()} == {f"workday-{READERS['workday']}"}


def test_workday_requests_are_spaced_and_stop_for_the_run_after_repeated_rate_limits(tmp_path):
    store = seed(tmp_path, [WORKDAY + str(i) for i in range(5)])
    routes = {CXS + str(i): 429 for i in range(5)}
    slept, fetches = [], []
    with client_for(routes, fetches) as web, model_for() as ai:
        assert run(store, client=web, model_client=ai, sleep=slept.append)['fetched']['limited'] == job_details.MAX_LIMITED
    assert len(fetches) == job_details.MAX_LIMITED and details(store) == {}
    assert len(slept) == job_details.MAX_LIMITED - 1 and all(s > job_details.WORKDAY_PACE for s in slept)
    store = seed(tmp_path / 'spaced', [WORKDAY + '1', WORKDAY + '2', GH + '3'])
    routes = {CXS + '1': {'jobPostingInfo': {'jobDescription': POSTING}}, CXS + '2': {'jobPostingInfo': {'jobDescription': POSTING}},
              api(3): {'content': POSTING}}
    slept, fetches = [], []
    with client_for(routes, fetches) as web, model_for() as ai:
        assert run(store, client=web, model_client=ai, sleep=slept.append)['fetched']['ok'] == 3
    # The Greenhouse posting does not wait behind Workday's spacing.
    assert len(slept) == 1 and 5 < slept[0] <= job_details.WORKDAY_PACE and api(3) in fetches[:2]


def test_workday_errors_from_the_previous_reader_are_read_again_once(tmp_path):
    store = seed(tmp_path, [WORKDAY + '1', GH + '2'])
    with client_for({api(2): 404}) as web, model_for() as ai:
        run(store, client=web, model_client=ai)
    with store.connect(True) as c:
        # As stored before readers were recorded: errors at the attempt limit.
        c.execute("UPDATE job_details SET reader=NULL,attempts=3,status=CASE WHEN url LIKE '%workday%' THEN 'error' ELSE status END")
    fetches = []
    with client_for({CXS + '1': {'jobPostingInfo': {'jobDescription': POSTING}}}, fetches) as web, model_for() as ai:
        run(store, client=web, model_client=ai)
        assert details(store)[WORKDAY + '1']['status'] == 'ok' and details(store)[WORKDAY + '1']['attempts'] == 1
        fetches.clear()
        run(store, client=web, model_client=ai)
    assert fetches == []  # The gone Greenhouse posting was retried once and stays gone.


def test_a_long_retry_after_keeps_the_run_lock_while_waiting(tmp_path):
    store = seed(tmp_path, [WORKDAY + '1', WORKDAY + '2'])
    posting = {'jobPostingInfo': {'jobDescription': POSTING}}
    shared = queue(httpx.Response(429, headers={'Retry-After': '300'}), httpx.Response(200, json=posting))
    slept = []

    def sleep(seconds):
        # The lock lasts 180 seconds; every wait starts with a renewed lock.
        with store.connect() as c:
            assert c.execute("SELECT expires FROM locks WHERE name='job-details'").fetchone()[0] > time.time() + 170
        slept.append(seconds)
    with client_for({CXS + '1': shared, CXS + '2': shared}) as web, model_for() as ai:
        assert run(store, client=web, model_client=ai, sleep=sleep)['fetched']['ok'] == 1
    assert slept[:4] == [60.0] * 4 and 299 < sum(slept) <= 300


def test_a_response_slower_than_the_request_limit_is_not_read(tmp_path, monkeypatch):
    monkeypatch.setattr(job_details, 'REQUEST_SECONDS', -1)
    url = 'https://careers.example.com/job/1'
    store = seed(tmp_path, [url])
    with client_for({url: page({'@type': 'JobPosting', 'description': POSTING})}) as web, model_for() as ai:
        assert run(store, client=web, model_client=ai)['fetched']['error'] == 1


@pytest.mark.parametrize('value,seconds', [('120', 120), ('0', 1), (None, 60), ('soon', 60),
                                           ('Wed, 21 Oct 2015 07:28:00 GMT', 1), ('86400', 3600)])
def test_retry_after_is_honoured_within_bounds(value, seconds):
    assert wait_seconds(value) == seconds


def page(*blocks, body=''):
    scripts = ''.join(f'<script type="application/ld+json">{b if isinstance(b, str) else json.dumps(b)}</script>' for b in blocks)
    return f'<html><head>{scripts}</head><body>{body}</body></html>'


def test_a_page_is_read_from_its_one_job_posting_markup(tmp_path):
    url = 'https://careers.example.com/job/1'
    graph = {'@context': 'https://schema.org', '@graph': [
        {'@type': 'Organization', 'name': 'Acme'},
        {'@type': ['JobPosting'], 'title': 'Engineer', 'description': '&lt;p&gt;' + POSTING + '&lt;/p&gt;',
         'qualifications': 'Bachelor degree in computer science.'}]}
    store = seed(tmp_path, [url])
    with client_for({url: page('{not json', graph)}) as web, model_for() as ai:
        assert run(store, client=web, model_client=ai)['fetched']['ok'] == 1
    saved = details(store)[url]
    assert saved['text'].startswith(POSTING.strip()) and saved['text'].endswith('Bachelor degree in computer science.')
    assert saved['reader'] == f"page-{READERS['page']}" and saved['facts_policy'] == POLICY


@pytest.mark.parametrize('html', [
    page(),
    page({'@type': 'JobPosting', 'description': POSTING}, {'@type': 'JobPosting', 'description': 'Other role. ' * 30}),
    page({'@type': 'Organization', 'description': POSTING}),
], ids=['no markup', 'listing of several postings', 'no job posting'])
def test_a_page_without_its_own_posting_markup_is_unsupported(tmp_path, html):
    url = 'https://careers.example.com/job/1'
    store = seed(tmp_path, [url])
    with client_for({url: html}) as web, model_for() as ai:
        assert run(store, client=web, model_client=ai)['fetched']['unsupported'] == 1
        fetches = []
    with client_for({url: html}, fetches) as web, model_for() as ai:
        run(store, client=web, model_client=ai)
    assert details(store)[url]['status'] == 'unsupported' and fetches == []


def test_known_career_sites_are_read_from_their_posting_pages_and_apis(tmp_path):
    urls = {
        'icims': 'https://careers-acme.icims.com/jobs/2729/analyst/job?mobile=true',
        'amazon': 'https://www.amazon.jobs/jobs/10529546/apply',
        'tiktok': 'https://lifeattiktok.com/search/7681779180341709109',
        'oracle': 'https://acme.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/1234',
        'workable': 'https://apply.workable.com/acme/j/ABC123DEF0/',
        'eightfold': 'https://apply.careers.microsoft.com/careers/job/1970393556986145',
        'bamboohr': 'https://acme.bamboohr.com/careers/85',
        'ultipro': ULTIPRO,
        'apple': 'https://jobs.apple.com/en-us/details/200674218-0157',
    }
    hydration = json.dumps({'loaderData': {'root': {}, 'jobDetails': {'jobsData': {
        'jobSummary': POSTING, 'minimumQualifications': 'BS in CS', 'postingTitle': 'Engineer'}}}})
    amazon_slug = AMAZON_PAGE + '/software-development-engineer'
    routes = {
        ICIMS_PAGE: page({'@type': 'JobPosting', 'description': POSTING}),
        AMAZON_PAGE: lambda request: httpx.Response(302, headers={'Location': '/en/jobs/10529546/software-development-engineer'}),
        amazon_slug: ('<div class="container" id="job-detail-body"><div class="content"><div class="section description"></div>'
                      f'<div class="section"><h2>Description</h2><p>{POSTING}</p></div>'
                      '<div class="section"><h2>Basic Qualifications</h2><p>- Bachelor degree</p></div></div></div>'),
        urls['tiktok']: ('<p class="text-[32px]">Responsibilities</p><p class="tt-text whitespace-pre-line">'
                         f'{POSTING}</p><p class="tt-text whitespace-pre-line">Minimum Qualifications:\n- BS</p>'),
        ORACLE_API: {'items': [{'ExternalDescriptionStr': POSTING, 'ExternalQualificationsStr': 'BS in CS'}]},
        'https://apply.workable.com/api/v2/accounts/acme/jobs/ABC123DEF0': {'description': POSTING, 'requirements': 'BS in CS'},
        'https://apply.careers.microsoft.com/api/apply/v2/jobs/1970393556986145?domain=microsoft.com': {'job_description': POSTING},
        'https://acme.bamboohr.com/careers/85/detail': {'result': {'jobOpening': {'description': POSTING}}},
        ULTIPRO: ('<script>new US.Opportunity.CandidateOpportunityDetail('
                  + json.dumps({'Id': '2225e962', 'Description': POSTING, 'Links': [{'Href': '/x)'}]}) + ');</script>'),
        APPLE_PAGE: lambda request: httpx.Response(301, headers={'Location': APPLE_PAGE + '/software-engineer'}),
        APPLE_PAGE + '/software-engineer': ('<script>window.__staticRouterHydrationData = JSON.parse('
                                            + json.dumps(hydration) + ');</script>'),
    }
    store = seed(tmp_path, list(urls.values()))
    with client_for(routes) as web, model_for() as ai:
        assert run(store, client=web, model_client=ai, sleep=lambda s: None)['fetched']['ok'] == len(urls)
    saved = details(store)
    for reader, url in urls.items():
        assert saved[url]['reader'] == f'{reader}-{READERS[reader]}' and POSTING.strip()[:60] in saved[url]['text']
    assert 'Basic Qualifications\n - Bachelor degree' in saved[urls['amazon']]['text']
    assert saved[urls['tiktok']]['text'].endswith('Minimum Qualifications:\n- BS')
    assert 'Responsibilities' not in saved[urls['tiktok']]['text']
    assert saved[urls['apple']]['text'].endswith('BS in CS') and 'Engineer' not in saved[urls['apple']]['text']


def test_redirects_are_followed_only_on_the_same_host(tmp_path):
    url = 'https://careers.example.com/job/1'
    fetches = []
    routes = {url: lambda request: httpx.Response(302, headers={'Location': 'https://elsewhere.example/job/1'}),
              'https://elsewhere.example/job/1': page({'@type': 'JobPosting', 'description': POSTING})}
    store = seed(tmp_path, [url])
    with client_for(routes, fetches) as web, model_for() as ai:
        assert run(store, client=web, model_client=ai)['fetched']['unsupported'] == 1
    assert fetches == [url]
    loop = {url: lambda request: httpx.Response(301, headers={'Location': url})}
    store = seed(tmp_path / 'loop', [url])
    fetches.clear()
    with client_for(loop, fetches) as web, model_for() as ai:
        assert run(store, client=web, model_client=ai)['fetched']['error'] == 1
    assert len(fetches) == job_details.MAX_REDIRECTS + 1


def test_an_oversized_page_is_not_read(tmp_path, monkeypatch):
    monkeypatch.setattr(job_details, 'MAX_RESPONSE', 1_000)
    url = 'https://careers.example.com/job/1'
    store = seed(tmp_path, [url])
    with client_for({url: page({'@type': 'JobPosting', 'description': POSTING * 3})}) as web, model_for() as ai:
        assert run(store, client=web, model_client=ai)['fetched']['error'] == 1


def test_unread_postings_are_read_again_when_their_reader_changes_and_read_ones_are_kept(tmp_path, monkeypatch):
    icims = 'https://careers-acme.icims.com/jobs/2729/analyst/job'
    plain = 'https://careers.example.com/job/2'
    store = seed(tmp_path, [icims, plain, GH + '3'])
    routes = {ICIMS_PAGE: page({'@type': 'JobPosting', 'description': POSTING}), plain: page(), api(3): {'content': POSTING}}
    with client_for(routes) as web, model_for() as ai:
        run(store, client=web, model_client=ai)
    with store.connect(True) as c:
        # Stored before iCIMS had a reader.
        c.execute("UPDATE job_details SET status='unsupported',text='',reader=NULL,attempts=1 WHERE url=?", (icims,))
    fetches = []
    with client_for(routes, fetches) as web, model_for() as ai:
        assert run(store, client=web, model_client=ai)['fetched']['ok'] == 1
        assert fetches == [ICIMS_PAGE] and details(store)[icims]['attempts'] == 1
        fetches.clear()
        run(store, client=web, model_client=ai)
        assert fetches == []
        monkeypatch.setitem(READERS, 'page', READERS['page'] + 1)
        monkeypatch.setitem(READERS, 'greenhouse', READERS['greenhouse'] + 1)
        run(store, client=web, model_client=ai)
    # A new page reader reads the page it could not read; read postings stay read.
    assert fetches == [plain]


@pytest.mark.parametrize('address', ['127.0.0.1', '10.1.2.3', '169.254.169.254', '192.168.0.1', '100.64.0.1', '::1',
                                     'fe80::1', '224.0.0.1', '0.0.0.0'])
def test_pages_on_private_addresses_are_not_connected(monkeypatch, address):
    monkeypatch.setattr(socket, 'getaddrinfo', lambda *a, **k: [(socket.AF_INET, socket.SOCK_STREAM, 6, '', (address, 443))])
    monkeypatch.setattr(httpcore.SyncBackend, 'connect_tcp', lambda *a, **k: pytest.fail('connected'))
    assert public_addresses('careers.example.com', 443) == []
    with public_client() as client, pytest.raises(httpx.ConnectError):
        client.get('https://careers.example.com/job/1')


def test_a_host_with_any_private_address_is_refused_and_public_hosts_connect_to_the_checked_address(monkeypatch):
    answers = {'mixed.example': ['93.184.216.34', '10.0.0.1'], 'public.example': ['93.184.216.34']}
    monkeypatch.setattr(socket, 'getaddrinfo', lambda host, *a, **k: [
        (socket.AF_INET, socket.SOCK_STREAM, 6, '', (ip, 443)) for ip in answers[host]])
    assert public_addresses('mixed.example', 443) == []
    connected = []
    monkeypatch.setattr(httpcore.SyncBackend, 'connect_tcp', lambda self, host, *a, **k: connected.append(host) or 'stream')
    assert job_details.PublicBackend().connect_tcp('public.example', 443) == 'stream'
    assert connected == ['93.184.216.34']


@pytest.mark.parametrize('host_count', [2, 3, 4, 5])
def test_posting_workers_overlap_across_hosts_and_serialize_each_hosts_cache(tmp_path, monkeypatch, host_count):
    import threading

    urls = [f'https://employer-{host}.example.org/jobs/{i}' for i in range(2) for host in range(host_count)]
    store = seed(tmp_path, urls)
    barrier = threading.Barrier(min(host_count, 4), timeout=5)
    active, seen, caches = set(), set(), {}
    lock = threading.Lock()
    def read(client, url, cache):
        host, _ = job_details.pace(url)
        with lock:
            assert host not in active
            active.add(host)
            assert len(active) <= 4
            first_wave = len(seen) < barrier.parties
            seen.add(url)
            assert caches.setdefault(host, cache) is cache
        try:
            if first_wave:
                barrier.wait()
            return 'synthetic', 'ok', POSTING
        finally:
            with lock:
                active.remove(host)
    monkeypatch.setattr(job_details, 'read_posting', read)
    with store.connect(True) as c:
        c.execute('INSERT INTO locks VALUES(?,?,?)', (job_details.LOCK, 'owner', time.time() + 180))
    assert job_details.fetch_unread(store, 'owner', None, len(urls), sleep=lambda _: None)['ok'] == len(urls)
    assert seen == set(urls) == set(details(store))
    assert len({id(cache) for cache in caches.values()}) == host_count


def test_fetch_and_fact_batches_keep_newest_first_and_advance_the_backlog(tmp_path):
    store = seed(tmp_path, [GH + str(i) for i in range(12)])
    with store.connect(True) as c:
        ids = [r[0] for r in c.execute('SELECT job_id FROM board_jobs ORDER BY job_id')]
        c.executemany('UPDATE board_jobs SET added_at=? WHERE job_id=?', enumerate(ids))
    def check(select):
        newest = list(reversed(ids))
        assert [r['job_id'] for r in select(store, 3)] == newest[:3]
        assert [r['job_id'] for r in select(store, 8)] == newest[:7] + ids[:1]
        assert sorted(r['job_id'] for r in select(store, 16)) == ids
    check(job_details.unread)
    with store.connect(True) as c:
        c.execute("""INSERT INTO job_details(job_id,url,status,text,fetched_at)
            SELECT job_id,json_extract(payload,'$.apply_url'),'ok',?,0 FROM board_jobs""", (POSTING,))
    check(job_details.without_facts)
