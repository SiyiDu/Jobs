"""Judge each title's level and kind of work, read each open posting once and judge each
company's direction, for ranking. A posting that states a requirement ruling out
visa sponsorship removes its role once the quote is confirmed.

Postings come from public ATS APIs on fixed hosts. A posting that cannot be read
is ranked from its title. A fact whose quote is not in the posting is unstated.
Facts belong to the posting they were read from: a posting read again from a
different URL is extracted again.
The quote shows where a fact came from; it does not prove the reading is right.
"""
import hashlib
import html
import json
import re
import secrets
import time
from urllib.parse import quote, unquote, urlsplit

import httpx

from .luna_screening import MODEL, ScreeningError, api_key, failure_summary, request_output
from . import company_directions, posting_requirements, title_families, title_levels
from .role_families import DESCRIPTIONS, FAMILIES
from .workday_identity import endpoint as workday_endpoint

LOCK = 'job-details'
MAX_POSTING = 30_000
MODEL_POSTING = 16_000
MIN_POSTING = 200
MAX_ATTEMPTS = 3
RETRY_AFTER = 6 * 3600
FETCH_SECONDS = 900
MAX_RESPONSE = 8_000_000
# Failures that belong to the postings in a request, not to the provider.
POSTING_ERRORS = {'provider_incomplete', 'provider_shape', 'job_coverage'}
PAY_BOUNDS = {'year': (10_000, 2_000_000), 'month': (500, 100_000), 'hour': (5, 1_000)}
# Longest stored description of the employer, which company directions read.
MAX_COMPANY_QUOTE = 1_000

SLUG = re.compile(r'[A-Za-z0-9][A-Za-z0-9._ -]{0,127}')
UUID = re.compile(r'[0-9a-fA-F-]{36}')

# The posting's primary work uses the same family descriptions as the title
# judgment, so a posting and its title never read one kind of work differently.
# A posting also shows what a title cannot: whether an AI role builds a product on
# existing models, which is software work, or builds the models.
WORK = '\n'.join(
    ['primary_work: the main daily work of the person in this role, quoted from the passage that describes their own '
     'duties. Passages about the employer, team or program describe where the work happens. When the duties span '
     'more than one kind of work, choose the one the person does day to day. Building products on existing AI '
     'models, such as agents, LLM applications and AI features, is software work; ai_ml is training, evaluating or '
     'researching the models themselves.']
    + [f'- {family}: {text}' for family, text in DESCRIPTIONS.items() if family != 'unknown']
    + ['- unknown: the duties are not described, or they are another kind of work, such as sales, marketing, '
       'business, product management, design, data analysis or data science.'])

PROMPT = '''You read US job postings and report what each one states. A later program ranks the roles.
Each fact has a quote: the shortest passage copied exactly from that posting which states the fact. A fact the posting does not state takes its empty value and an empty quote.

sponsorship:
- no_sponsorship: the employer will not sponsor work visas for this role, now or in the future, or requires authorization to work without sponsorship now or in the future.
- citizen_or_clearance: the role requires US citizenship, status as a US person, permanent residency, or holding or obtaining a security clearance.
- available: the employer offers visa sponsorship for this role.
- unstated: every other case. Export-control license wording, blank form labels, equal-opportunity text, and statements that a clearance is preferred belong here.

min_years_bachelors: the years of full-time professional experience required of a candidate whose highest degree is a bachelor's. When a posting lists several degree paths, read the bachelor's path. It is null when the years are preferred, count internships or coursework, describe one tool or skill, describe the company, or substitute for a degree.

early_career: true when the posting says the role is for new graduates, recent graduates, entry-level or early-career candidates, or asks for 0 to 1 year of experience.

{work}

company_quote: the passage, at most three sentences, copied exactly from the posting that describes what the employer does: its business, products or customers. It is empty when the posting does not describe the employer.

salary_min, salary_max, salary_period: the stated base pay range in US dollars. Write whole dollars, so $120k is 120000. salary_period is the period the posting states the pay for: year, month or hour. It is unstated with null amounts when the posting gives no US dollar base pay.'''.format(work=WORK)

_QUOTE = {'type': 'string'}
_NULLABLE_NUMBER = {'type': ['number', 'null']}
FACT_SCHEMA = {
    'type': 'object', 'additionalProperties': False,
    'properties': {
        'sponsorship': {'type': 'string', 'enum': ['no_sponsorship', 'citizen_or_clearance', 'available', 'unstated']},
        'sponsorship_quote': _QUOTE,
        'min_years_bachelors': {'type': ['integer', 'null']},
        'min_years_quote': _QUOTE,
        'early_career': {'type': 'boolean'},
        'early_career_quote': _QUOTE,
        'primary_work': {'type': 'string', 'enum': sorted(FAMILIES)},
        'primary_work_quote': _QUOTE,
        'salary_min': _NULLABLE_NUMBER,
        'salary_max': _NULLABLE_NUMBER,
        'salary_period': {'type': 'string', 'enum': ['year', 'month', 'hour', 'unstated']},
        'salary_quote': _QUOTE,
        'company_quote': _QUOTE,
    },
}
FACT_SCHEMA['required'] = list(FACT_SCHEMA['properties'])
POLICY = hashlib.sha256((PROMPT + json.dumps(FACT_SCHEMA, sort_keys=True)).encode()).hexdigest()[:16]


def posting_request(url):
    """Map a feed URL to (ats, API URL, posting key) on a fixed public host."""
    try:
        p = urlsplit(url or '')
        if p.scheme != 'https' or p.username or p.password or p.port not in (None, 443) or len(url) > 4096:
            return None
    except (TypeError, ValueError):
        return None
    host = (p.hostname or '').lower()
    parts = [unquote(x) for x in p.path.split('/') if x]
    if host.endswith('.greenhouse.io') and 'jobs' in parts:
        i = parts.index('jobs')
        if 0 < i < len(parts) - 1 and SLUG.fullmatch(parts[i-1]) and parts[i+1].isdigit():
            return 'greenhouse', f'https://boards-api.greenhouse.io/v1/boards/{quote(parts[i-1])}/jobs/{parts[i+1]}?content=true', None
    elif host == 'jobs.lever.co' and len(parts) >= 2 and SLUG.fullmatch(parts[0]) and UUID.fullmatch(parts[1]):
        return 'lever', f'https://api.lever.co/v0/postings/{quote(parts[0])}/{parts[1]}', None
    elif host == 'jobs.ashbyhq.com' and len(parts) >= 2 and SLUG.fullmatch(parts[0]) and UUID.fullmatch(parts[1]):
        return 'ashby', f'https://api.ashbyhq.com/posting-api/job-board/{quote(parts[0])}', parts[1].lower()
    elif host == 'jobs.smartrecruiters.com' and len(parts) >= 2 and SLUG.fullmatch(parts[0]):
        posting = parts[1].split('-')[0]
        if posting.isdigit():
            return 'smartrecruiters', f'https://api.smartrecruiters.com/v1/companies/{quote(parts[0])}/postings/{posting}', None
    elif host.endswith('.myworkdayjobs.com'):
        target = workday_endpoint(url)
        if target: return 'workday', target['cxs_url'], None
    return None


def plain_text(value):
    value = re.sub(r'<(?:br|/p|/li|/div|/h\d)[^>]*>', '\n', html.unescape(value or ''), flags=re.I)
    value = html.unescape(re.sub(r'<[^>]+>', ' ', value))
    return re.sub(r'[ \t\xa0]+', ' ', value).strip()[:MAX_POSTING]


def posting_body(ats, data, key):
    if ats == 'greenhouse': return data.get('content') or ''
    if ats == 'lever':
        lists = ' '.join(f"{x.get('text','')} {x.get('content','')}" for x in data.get('lists') or [])
        return ' '.join([data.get('descriptionPlain') or '', lists, data.get('additionalPlain') or ''])
    if ats == 'ashby':
        posting = next((j for j in data.get('jobs') or [] if str(j.get('id','')).lower() == key), {})
        return posting.get('descriptionPlain') or posting.get('descriptionHtml') or ''
    if ats == 'workday': return (data.get('jobPostingInfo') or {}).get('jobDescription') or ''
    if ats == 'smartrecruiters':
        sections = (data.get('jobAd') or {}).get('sections') or {}
        return ' '.join((v or {}).get('text', '') for v in sections.values())
    return ''


def get_json(client, url, responses):
    """Return (status, data). One board response serves all its postings in a run."""
    if url in responses: return responses[url]
    try:
        response = client.get(url)
        if response.status_code in {404, 410}: outcome = 'missing', None
        elif response.status_code != 200 or len(response.content) > MAX_RESPONSE: outcome = 'error', None
        else:
            data = response.json()
            outcome = ('ok', data) if isinstance(data, dict) else ('error', None)
    except (httpx.HTTPError, ValueError):
        outcome = 'error', None
    responses[url] = outcome
    return outcome


def read_posting(client, url, responses):
    target = posting_request(url)
    if not target: return 'unsupported', ''
    ats, api_url, key = target
    status, data = get_json(client, api_url, responses)
    if status != 'ok': return status, ''
    try:
        text = plain_text(posting_body(ats, data, key))
    except (AttributeError, TypeError):
        return 'error', ''
    return ('ok', text) if len(text) >= MIN_POSTING else ('missing', '')


def _normal(value):
    value = value.translate({0x2018: "'", 0x2019: "'", 0x201c: '"', 0x201d: '"', 0x2013: '-', 0x2014: '-', 0x2010: '-', 0x2011: '-', 0xa0: ' '})
    return re.sub(r'\s+', ' ', value).strip().casefold()


def cited(posting, value):
    value = _normal(value if isinstance(value, str) else '')
    return len(value) >= 4 and value in posting


def amount_in(quote_text, amount):
    for number, thousands in re.findall(r'(\d[\d,]*(?:\.\d+)?)\s*(k\b)?', quote_text, re.I):
        stated = float(number.replace(',', '')) * (1000 if thousands else 1)
        if abs(stated - amount) < 0.01: return True
    return False


def checked_salary(item, posting):
    empty = {'salary_min': None, 'salary_max': None, 'salary_period': 'unstated', 'salary_quote': ''}
    period, text = item['salary_period'], item['salary_quote']
    low, high = item['salary_min'], item['salary_max']
    bounds = PAY_BOUNDS.get(period)
    amounts = [v for v in (low, high) if v is not None]
    if not bounds or not amounts or not cited(posting, text): return empty
    if any(not bounds[0] <= v <= bounds[1] or not amount_in(text, v) for v in amounts): return empty
    if low is not None and high is not None and low > high: return empty
    return {'salary_min': low, 'salary_max': high, 'salary_period': period, 'salary_quote': text.strip()}


def checked_facts(item, text):
    """Keep only facts the posting supports. Everything else is unstated."""
    posting = _normal(text)
    sponsorship = item['sponsorship'] if cited(posting, item['sponsorship_quote']) else 'unstated'
    years = item['min_years_bachelors']
    if years is not None and (not 0 <= years <= 20 or not cited(posting, item['min_years_quote'])): years = None
    early = item['early_career'] and cited(posting, item['early_career_quote'])
    work = item['primary_work'] if cited(posting, item['primary_work_quote']) else 'unknown'
    about = item['company_quote'].strip() if cited(posting, item['company_quote']) else ''
    return {
        'sponsorship': sponsorship, 'sponsorship_quote': item['sponsorship_quote'].strip() if sponsorship != 'unstated' else '',
        'min_years': years, 'min_years_quote': item['min_years_quote'].strip() if years is not None else '',
        'early_career': bool(early), 'early_career_quote': item['early_career_quote'].strip() if early else '',
        'primary_work': work, 'primary_work_quote': item['primary_work_quote'].strip() if work != 'unknown' else '',
        **checked_salary(item, posting),
        'company_quote': about[:MAX_COMPANY_QUOTE],
    }


def extract(client, rows):
    references = {f'job_{index}': row for index, row in enumerate(rows)}
    schema = {'type': 'object', 'required': ['jobs'], 'additionalProperties': False, 'properties': {'jobs': {
        'type': 'object', 'required': list(references), 'additionalProperties': False,
        'properties': {ref: FACT_SCHEMA for ref in references}}}}
    inputs = [{'id': ref, 'title': row['title'], 'posting': row['text'][:MODEL_POSTING]} for ref, row in references.items()]
    decoded, usage = request_output(client, PROMPT, inputs, schema)
    jobs = decoded.get('jobs') if isinstance(decoded, dict) else None
    if not isinstance(jobs, dict): raise ScreeningError('provider_shape')
    if set(jobs) != set(references): raise ScreeningError('job_coverage')
    try:
        return {row['job_id']: checked_facts(jobs[ref], row['text']) for ref, row in references.items()}, usage
    except (KeyError, TypeError, AttributeError) as exc:
        raise ScreeningError('provider_shape') from exc


_OPEN = '''JOIN applications a ON a.job_id=b.job_id
    LEFT JOIN job_screening q ON q.job_id=b.job_id AND q.kind=b.kind
    WHERE b.active=1 AND b.foreign_only=0 AND a.status='not_started' AND a.version=0
      AND coalesce(q.state,'')!='trash' '''


def unread(store, limit):
    """Open postings never read, due for a retry, reopened after their text was
    released, or unread so far and now carrying a different apply URL."""
    with store.connect() as c:
        return c.execute('''SELECT b.job_id,json_extract(b.payload,'$.apply_url') AS url,max(b.added_at) AS added
            FROM board_jobs b LEFT JOIN job_details d ON d.job_id=b.job_id ''' + _OPEN + '''
            GROUP BY b.job_id
            HAVING d.job_id IS NULL OR (d.status='ok' AND d.text='')
                OR (d.status='error' AND d.attempts<? AND d.fetched_at<?)
                OR (d.status!='ok' AND sum(d.url=coalesce(json_extract(b.payload,'$.apply_url'),''))=0)
            ORDER BY added DESC,b.job_id LIMIT ?''',
            (MAX_ATTEMPTS, time.time() - RETRY_AFTER, limit)).fetchall()


def without_facts(store, limit):
    with store.connect() as c:
        return c.execute('''SELECT b.job_id,min(b.title) AS title,d.text,max(b.added_at) AS added
            FROM board_jobs b JOIN job_details d ON d.job_id=b.job_id ''' + _OPEN + '''
              AND d.status='ok' AND d.text!='' AND d.facts_policy IS NOT ?
            GROUP BY b.job_id ORDER BY added DESC,b.job_id LIMIT ?''', (POLICY, limit)).fetchall()


def renew(c, owner):
    if c.execute('UPDATE locks SET expires=? WHERE name=? AND owner=?', (time.time() + 180, LOCK, owner)).rowcount != 1:
        raise ScreeningError('lock_lost')


def fetch_unread(store, owner, client, limit):
    counts = {'ok': 0, 'unsupported': 0, 'missing': 0, 'error': 0}
    responses = {}
    deadline = time.monotonic() + FETCH_SECONDS
    for row in unread(store, limit):
        if time.monotonic() > deadline: break
        url = row['url'] or ''
        status, text = read_posting(client, url, responses)
        counts[status] += 1
        with store.connect(True) as c:
            renew(c, owner)
            c.execute('''INSERT INTO job_details(job_id,url,status,fetched_at,text) VALUES(?,?,?,?,?)
                ON CONFLICT(job_id) DO UPDATE SET url=excluded.url,status=excluded.status,
                fetched_at=excluded.fetched_at,text=excluded.text,
                attempts=CASE WHEN job_details.url=excluded.url THEN job_details.attempts+1 ELSE 1 END,
                facts_policy=CASE WHEN job_details.url=excluded.url THEN job_details.facts_policy END''',
                (row['job_id'], url, status, time.time(), text))
    return counts


def extract_each(client, rows):
    """Facts per job and the usage of every request. When a request fails on
    its postings, each posting is read alone and the one that fails gets None."""
    try:
        facts, usage = extract(client, rows)
        return facts, [usage]
    except ScreeningError as exc:
        if exc.code not in POSTING_ERRORS: raise
        if len(rows) == 1: return {rows[0]['job_id']: None}, []
    facts, usage = {}, []
    for row in rows:
        one, used = extract_each(client, [row])
        facts.update(one)
        usage += used
    return facts, usage


def read_facts(store, owner, client, max_batches, batch_size):
    """Return (extracted, unreadable). An unreadable posting keeps no facts and
    waits for changed extraction rules, so it cannot hold back older postings."""
    extracted = unreadable = 0
    for _ in range(max_batches):
        rows = without_facts(store, batch_size)
        if not rows: break
        facts, usage = extract_each(client, rows)
        now = time.time()
        with store.connect(True) as c:
            renew(c, owner)
            c.executemany('UPDATE job_details SET facts=?,facts_policy=?,facts_at=? WHERE job_id=?',
                          [(json.dumps(value, ensure_ascii=False) if value else None, POLICY, now, job_id)
                           for job_id, value in facts.items()])
            c.execute("INSERT INTO audit(event,actor,created,payload) VALUES('job_facts_usage',?,?,?)",
                      (MODEL, now, json.dumps({'policy': POLICY, 'jobs': len(rows), 'usage': usage})))
        failed = sum(value is None for value in facts.values())
        unreadable += failed
        extracted += len(rows) - failed
    return extracted, unreadable


def release_closed(store, owner):
    """Posting text is kept only while the role is open; its facts stay."""
    with store.connect(True) as c:
        renew(c, owner)
        c.execute("UPDATE job_details SET text='' WHERE text!='' AND job_id NOT IN (SELECT b.job_id FROM board_jobs b "
                  + _OPEN + ')')


def failure(exc):
    summary = failure_summary(exc)
    return {'details': summary.pop('screening'), **summary}


def run(store, max_fetch=200, max_batches=20, batch_size=8, client=None, model_client=None):
    owner = secrets.token_hex(12)
    now = time.time()
    with store.connect(True) as c:
        lock = c.execute('SELECT * FROM locks WHERE name=?', (LOCK,)).fetchone()
        if lock and lock['expires'] > now: return {'details': 'already_running'}
        c.execute('INSERT INTO locks VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET owner=excluded.owner,expires=excluded.expires', (LOCK, owner, now + 180))
    owned_client, owned_model = client is None, model_client is None
    try:
        if owned_client:
            client = httpx.Client(timeout=20, follow_redirects=False, trust_env=False,
                                  headers={'User-Agent': 'Jobs/0.1', 'Accept': 'application/json'})
        release_closed(store, owner)
        fetched = fetch_unread(store, owner, client, max_fetch)
        if owned_model:
            model_client = httpx.Client(timeout=90, trust_env=False, headers={'Authorization': 'Bearer ' + api_key()})
        titles = title_levels.read(store, model_client, max_batches, before_write=lambda c: renew(c, owner))
        families = title_families.read(store, model_client, max_batches, before_write=lambda c: renew(c, owner))
        extracted, unreadable = read_facts(store, owner, model_client, max_batches, batch_size)
        # After the facts, so a company new in this run is judged with its description.
        companies = company_directions.read(store, model_client, max_batches, before_write=lambda c: renew(c, owner))
        requirements = posting_requirements.read(store, model_client, max_batches, POLICY,
                                                 before_write=lambda c: renew(c, owner))
        with store.connect(True) as c:
            renew(c, owner)
            screened = posting_requirements.apply(c, POLICY)
        return {'details': 'complete', 'titles': titles, 'families': families, 'fetched': fetched, 'extracted': extracted,
                'unreadable': unreadable, 'companies': companies, 'requirements': requirements,
                'removal_enabled': posting_requirements.enabled(), **screened}
    finally:
        if owned_client and client is not None: client.close()
        if owned_model and model_client is not None: model_client.close()
        with store.connect(True) as c:
            c.execute('DELETE FROM locks WHERE name=? AND owner=?', (LOCK, owner))
