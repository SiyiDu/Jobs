import hashlib
import json
import re
import time

import httpx
import pytest

from jobs_radar import company_directions, title_levels
from jobs_radar.application_records import ApplicationRecords
from jobs_radar.board import Board
from jobs_radar.company_directions import list_directions, set_direction
from jobs_radar.job_priority import CROWDED_COMPANY, RECENT_DAYS
from jobs_radar.luna_screening import ScreeningError
from jobs_radar.store import Store
from judged import judge_families
from test_store import observation

# The categories and guidance frozen before the blind labeling (11/13).
FROZEN = 'a8bf2d915089d413f23a787ce654656e242970ad513d14da70335435c0c2d101'


def seed(tmp_path, companies, kind='newgrad', title='Software Engineer'):
    store = Store(tmp_path / 'directions.sqlite')
    add(store, companies, kind, title)
    return store


def add(store, companies, kind='newgrad', title='Software Engineer'):
    """One snapshot of the kind's stream; companies are names or (name, title)."""
    rows = [company if isinstance(company, tuple) else (company, title) for company in companies]
    store.ingest('simplify:' + kind, [{**observation(company=company, url=f'https://example.org/{kind}/{index}'),
                                       'source_id': f'{kind}-{index}', 'title': title, 'kind': kind}
                                      for index, (company, title) in enumerate(rows)], 'seed', scoped_only=True)
    judge_families(store)


def provider(answers, calls=None, default='enterprise_software'):
    """Answer each company question from `answers` by company name: a choice, a
    {choice: probability} map, a raw answer dict or the default choice."""
    def handler(request):
        body = json.loads(request.content)
        if calls is not None: calls.append(body)
        replies = []
        for question in body['questions']:
            name = json.loads(re.match(r'Company name: ("(?:[^"\\]|\\.)*")', question['instructions']).group(1))
            reply = answers.get(name, default)
            if isinstance(reply, str): reply = {reply: 0.95, 'other': 0.05} if reply != 'other' else {'other': 1.0}
            if isinstance(reply, dict) and 'type' not in reply:
                choice = max(reply, key=reply.get)
                reply = {'type': 'choice', 'choice': choice, 'confidence': reply[choice],
                         'probabilities': [{'value': value, 'probability': reply.get(value, 0)} for value in company_directions.CHOICES]}
            replies.append({'name': question['name'], **reply})
        return httpx.Response(200, json={'answers': replies})
    return httpx.Client(transport=httpx.MockTransport(handler))


def stored(store):
    with store.connect() as c:
        return {row['name']: (row['choice'], row['basis'], row['actor']) for row in c.execute('SELECT * FROM company_directions')}


def describe(store, company, text):
    """Store posting facts with an employer description for the company's first job."""
    with store.connect(True) as c:
        job = c.execute("SELECT job_id FROM board_jobs WHERE json_extract(payload,'$.company')=? LIMIT 1", (company,)).fetchone()[0]
        c.execute("INSERT OR REPLACE INTO job_details(job_id,url,status,fetched_at,facts,facts_policy) VALUES(?,?,'ok',?,?,'test')",
                  (job, 'https://example.org/posting', time.time(), json.dumps({'company_quote': text})))


def board_rows(store, kind='newgrad'):
    return Board(store).list(kind=kind)['jobs']


def test_the_frozen_categories_and_guidance_are_used_unchanged():
    policy = json.loads(company_directions.Path(company_directions.__file__).with_name('company-directions.json').read_text())
    assert hashlib.sha256(json.dumps([policy['guidance'], policy['choices']], sort_keys=True, ensure_ascii=False).encode()).hexdigest() == FROZEN
    assert len(company_directions.CHOICES) == 10 and {'other', 'unknown'} <= set(company_directions.CHOICES)
    assert set(company_directions.TARGETS) | {company_directions.AI} <= set(company_directions.CHOICES)


def test_each_company_is_judged_once_by_name_across_kinds(tmp_path):
    store = seed(tmp_path, ['Ledgerly', 'Ledgerly', 'Northwind Tools'])
    add(store, ['LEDGERLY ', 'Questline'], 'internship')
    calls = []
    with provider({'LEDGERLY': 'fintech_payments'}, calls) as client:
        assert company_directions.read(store, client, max_batches=5) == 3
        assert company_directions.read(store, client, max_batches=5) == 0
    assert len(calls) == 1 and calls[0]['model'] == 'gpt-6-luna'
    assert calls[0]['input'][0] == {'role': 'developer', 'content': company_directions.GUIDANCE}
    questions = calls[0]['questions']
    # Case and spacing variants are one company.
    assert sorted(q['instructions'] for q in questions) == sorted(
        f'Company name: "{name}". Classify its primary business.' for name in ('LEDGERLY', 'Northwind Tools', 'Questline'))
    assert all([c['value'] for c in q['choices']] == list(company_directions.CHOICES) for q in questions)
    saved = stored(store)
    assert {choice for choice, _, _ in saved.values()} == {'fintech_payments', 'enterprise_software'}
    assert all(basis == 'name' and actor == 'gpt-6-luna' for _, basis, actor in saved.values())


def test_a_described_company_is_asked_with_its_quoted_description(tmp_path):
    store = seed(tmp_path, ['Acme'])
    describe(store, 'Acme', 'Acme runs a payments network for small businesses.')
    calls = []
    with provider({'Acme': 'fintech_payments'}, calls) as client:
        company_directions.read(store, client, max_batches=5)
    assert calls[0]['questions'][0]['instructions'] == (
        'Company name: "Acme".' + company_directions.ABOUT + '"Acme runs a payments network for small businesses.".'
        ' Classify its primary business.')
    assert stored(store) == {'Acme': ('fintech_payments', 'description', 'gpt-6-luna')}


def test_an_unknown_company_is_asked_again_once_a_description_appears(tmp_path):
    store = seed(tmp_path, ['Zentrix', 'Ledgerly', 'Quill Labs'])
    calls = []
    with provider({'Zentrix': 'unknown', 'Ledgerly': 'fintech_payments', 'Quill Labs': {'type': 'refusal'}}, calls) as client:
        assert company_directions.read(store, client, max_batches=5) == 3
        # A known direction is not asked again when a description appears later.
        describe(store, 'Ledgerly', 'Ledgerly builds consumer budgeting apps.')
        assert company_directions.read(store, client, max_batches=5) == 0
        describe(store, 'Zentrix', 'Zentrix operates an online marketplace for used cars.')
        describe(store, 'Quill Labs', 'Quill Labs makes a mobile game.')
    with provider({'Zentrix': 'consumer_internet', 'Quill Labs': 'consumer_internet'}, calls) as client:
        assert company_directions.read(store, client, max_batches=5) == 2
        assert company_directions.read(store, client, max_batches=5) == 0
    assert stored(store) == {'Zentrix': ('consumer_internet', 'description', 'gpt-6-luna'),
                             'Ledgerly': ('fintech_payments', 'name', 'gpt-6-luna'),
                             'Quill Labs': ('consumer_internet', 'description', 'gpt-6-luna')}
    with store.connect(True) as c:
        c.execute("UPDATE company_directions SET choice='unknown' WHERE name='Zentrix'")
    # Judged unknown with its description: final until the judgment changes.
    with provider({}, calls) as client:
        assert company_directions.read(store, client, max_batches=5) == 0


def test_the_owner_direction_wins_and_the_model_never_replaces_it(tmp_path):
    store = seed(tmp_path, ['Ledgerly', 'Northwind Tools'])
    set_direction(store, 'Northwind Tools', 'quant_trading', 0)

    answer = provider({'Ledgerly': 'other'})

    def racing(request):
        # The owner sets a direction while the model is answering.
        set_direction(store, 'Ledgerly', 'consumer_internet', 0)
        return answer._transport.handle_request(request)
    with answer, httpx.Client(transport=httpx.MockTransport(racing)) as client:
        assert company_directions.read(store, client, max_batches=5) == 1
    assert stored(store) == {'Ledgerly': ('consumer_internet', 'owner', 'owner'), 'Northwind Tools': ('quant_trading', 'owner', 'owner')}
    with store.connect(True) as c:
        c.execute("UPDATE company_directions SET policy='older'")
    with provider({}) as client:
        assert company_directions.read(store, client, max_batches=5) == 0
    listed = {row['name']: row for row in list_directions(store)['companies']}
    assert listed['Ledgerly']['set_by'] == 'owner' and listed['Ledgerly']['label'] == '消费互联网'
    assert listed['Ledgerly']['probabilities'] == {'consumer_internet': 1.0}
    with pytest.raises(ValueError, match='changed'): set_direction(store, 'Ledgerly', 'other', 0)
    with pytest.raises(ValueError, match='Invalid'): set_direction(store, 'Ledgerly', 'banks', 1)
    # Handing the company back lets the model judge it again.
    assert set_direction(store, 'ledgerly', None, 1)['version'] == 0
    with provider({'Ledgerly': 'fintech_payments'}) as client:
        assert company_directions.read(store, client, max_batches=5) == 1
    assert stored(store)['Ledgerly'] == ('fintech_payments', 'name', 'gpt-6-luna')


def test_a_changed_judgment_asks_model_companies_again(tmp_path):
    store = seed(tmp_path, ['Ledgerly'])
    with provider({'Ledgerly': 'fintech_payments'}) as client:
        company_directions.read(store, client, max_batches=5)
        with store.connect(True) as c:
            c.execute("UPDATE company_directions SET policy='older',choice='other'")
        assert company_directions.read(store, client, max_batches=5) == 1
    assert stored(store) == {'Ledgerly': ('fintech_payments', 'name', 'gpt-6-luna')}


def test_deleted_and_closed_roles_do_not_ask_for_their_company(tmp_path):
    store = seed(tmp_path, ['Removed Co', 'Open Co'])
    board = Board(store)
    row = next(r for r in board._rows('newgrad') if r['company'] == 'Removed Co')
    board.review(row['id'], 'newgrad', 'trash', 'manual', 'Owner removal',
                 [{'url': row['apply_url'], 'quote': row['title'], 'observed_at': '2026-11-13T00:00:00Z'}],
                 row['fingerprint'], 0, 'remove-company', actor='web-owner')
    calls = []
    with provider({}, calls) as client:
        assert company_directions.read(store, client, max_batches=5) == 1
    assert [q['instructions'] for q in calls[0]['questions']] == ['Company name: "Open Co". Classify its primary business.']


def test_a_provider_failure_stores_nothing(tmp_path):
    store = seed(tmp_path, ['Ledgerly'])
    failing = httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, json={'answers': []})))
    with failing, pytest.raises(ScreeningError, match='provider_shape'):
        company_directions.read(store, failing, max_batches=5)
    assert stored(store) == {}


def test_ranking_and_display_use_the_selected_category_even_with_mixed_probabilities(tmp_path):
    store = seed(tmp_path, ['Ledgerly', 'Spread Co', 'Mostly Banking', 'Modelworks', 'Northwind Tools'], title='Software Engineer, New Grad')
    with store.connect(True) as c:
        c.execute("INSERT INTO decisions VALUES('title_level',?,?,'new_grad',0.99,0)", (title_levels.POLICY, 'Software Engineer, New Grad'))
    answers = {
        # Chosen with less than the title-level threshold; still a target company.
        'Ledgerly': {'fintech_payments': 0.83, 'traditional_banking': 0.17},
        # A non-target company stays outside even with substantial probability in target categories.
        'Spread Co': {'chips_compute': 0.65, 'consumer_internet': 0.2, 'quant_trading': 0.15},
        'Northwind Tools': 'enterprise_software',
        'Mostly Banking': {'traditional_banking': 0.8, 'fintech_payments': 0.2},
        'Modelworks': {'ai_products_infrastructure': 0.9, 'enterprise_software': 0.1},
    }
    with provider(answers) as client:
        company_directions.read(store, client, max_batches=5)
    rows = board_rows(store)
    assert {row['company'] for row in rows[:4]} == {'Ledgerly', 'Mostly Banking', 'Modelworks', 'Northwind Tools'}
    assert {row['tier'] for row in rows[:4]} == {1}
    assert [(row['company'], row['tier']) for row in rows[4:]] == [('Spread Co', 2)]
    shown = {row['company']: row['company_direction'] for row in rows}
    assert shown['Ledgerly'] == {'direction': 'fintech_payments', 'label': '金融科技或支付', 'target': True, 'ai': False, 'set_by': 'model'}
    assert shown['Spread Co']['direction'] == 'chips_compute' and shown['Spread Co']['target'] is False
    assert shown['Mostly Banking']['target'] is True


def test_a_junior_title_alone_stays_in_the_second_tier(tmp_path):
    store = seed(tmp_path, [('Ledgerly', 'Software Engineer I'), ('Ledgerly', 'Software Engineer, New Grad')])
    with store.connect(True) as c:
        c.executemany("INSERT INTO decisions VALUES('title_level',?,?,?,0.99,0)",
                      [(title_levels.POLICY, 'Software Engineer I', 'junior'), (title_levels.POLICY, 'Software Engineer, New Grad', 'new_grad')])
    set_direction(store, 'Ledgerly', 'fintech_payments', 0)
    assert {row['title']: row['tier'] for row in board_rows(store)} == {'Software Engineer, New Grad': 1, 'Software Engineer I': 2}


def application(company, days_ago, url):
    date = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(time.time() - days_ago * 86400))
    return {'action': 'create', 'value': dict(jobTitle='Engineer', jobLink=url, companyName=company, companyLink='',
                                              date=date, status='applied', profileName='Newgrad')}


def test_recent_applications_to_a_company_are_shown_and_a_crowded_company_comes_last(tmp_path):
    store = seed(tmp_path, ['Busy Co', 'Quiet Co', 'Some Co'], kind='internship')
    records = ApplicationRecords(store)
    urls = (f'https://jobs.lever.co/elsewhere/{index:08d}-2222-3333-4444-555555555555' for index in range(20))
    records.mutate([application('Busy Co', 1, next(urls)) for _ in range(CROWDED_COMPANY - 1)]
                   + [application('  BUSY CO', 2, next(urls)), application('Quiet Co', RECENT_DAYS + 1, next(urls)),
                      application('Some Co', 3, next(urls)), application('Gone Co', 1, next(urls))], 'recent-applications')
    gone = next(row for row in records.list()['applications'] if row['companyName'] == 'Gone Co')
    records.mutate([{'action': 'delete', 'application_id': gone['id'], 'expected_version': gone['version']}], 'delete-gone')
    rows = board_rows(store, 'internship')
    assert [row['company'] for row in rows][-1] == 'Busy Co' and {row['tier'] for row in rows} == {2}
    counts = {row['company']: row['company_recent_applications'] for row in rows}
    assert counts == {'Busy Co': CROWDED_COMPANY, 'Quiet Co': 0, 'Some Co': 1}
    # One application below the threshold leaves the company in place.
    with store.connect(True) as c:
        c.execute("UPDATE applications SET deleted=1 WHERE json_extract(record,'$.companyName')='  BUSY CO'")
    rows = board_rows(store, 'internship')
    assert {row['company']: row['company_recent_applications'] for row in rows}['Busy Co'] == CROWDED_COMPANY - 1
    assert [row['id'] for row in rows] == [row['id'] for row in sorted(rows, key=lambda row: (-row['added_at'], row['id']))]


def test_a_board_application_counts_for_its_job_company_too(tmp_path):
    store = seed(tmp_path, ['Ledgerly', 'Ledgerly'], kind='internship')
    board = Board(store)
    first = board._rows('internship')[0]
    board.mark_submitted(first['id'], 0, key='recent-submit')
    with store.connect(True) as c:
        # The record names the employer differently from the board.
        c.execute("UPDATE applications SET record=json_set(record,'$.companyName','Ledgerly Inc') WHERE job_id=?", (first['id'],))
    rows = Board(store).list(kind='internship', status='unsubmitted')['jobs']
    assert [row['company_recent_applications'] for row in rows] == [1]
