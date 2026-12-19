"""Resolve reviewed mirrors and permanent redirects between public ATS postings."""
import asyncio
import hashlib
import json
import re
import time
from urllib.parse import urlsplit

import httpx

from .intern_companies import normalize_company
from .job_duplicates import consolidate
from .job_match import job_key, posting_key
from .verified_postings import equivalent_keys


UUID = r'[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}'
SLUG = r'[a-zA-Z0-9_-]{1,150}'
LEVER = ('lever', re.compile(rf'(/{SLUG}/{UUID})(?:/apply)?/?'))
GREENHOUSE = ('greenhouse', re.compile(rf'(/{SLUG}/jobs/\d{{1,20}})/?'))
PLATFORMS = {
    'jobs.lever.co': LEVER,
    'jobs.eu.lever.co': LEVER,
    'jobs.ashbyhq.com': ('ashby', re.compile(rf'(/{SLUG}/{UUID})(?:/application)?/?')),
    'job-boards.greenhouse.io': GREENHOUSE,
    'boards.greenhouse.io': GREENHOUSE,
}
CHECK_INTERVAL = 7 * 86400
RETRY_INTERVAL = 6 * 3600
LIMIT = 32

# Public ATS pages reviewed on 2026-11-08 UTC. Their exact official title and
# the full role-specific responsibilities and qualifications agree. Lever
# includes an additional compensation block. Keep the original Lever identity.
REVIEWED = (
    ('https://jobs.ashbyhq.com/f7d8749a-72d6-407c-bf98-292ea630c73a/c0735824-2b3c-46a2-a888-99e7376a9606',
     'https://jobs.lever.co/shieldai/79c3b65f-ce0c-4868-bedf-4ddcc4cfe583',
     ('9da28765417929acd2db4b66eaea9e22075171e54d3a55f167d4362e18e163db',
      'd9158d7d1ad954711898a8085fb41cdc3f24d1aa098b6b5ba52290e6544d6799')),
)


def initialize(c):
    c.execute('''CREATE TABLE IF NOT EXISTS cross_platform_redirect_checks(
        url TEXT PRIMARY KEY, peers TEXT NOT NULL, next_check REAL NOT NULL)''')
    apply_reviewed(c)


def apply_reviewed(c, rows=None):
    incoming = {t[1] for r in rows or () if (t := endpoint(r.get('apply_url')))}
    for alias, target, hashes in REVIEWED:
        if (({alias, target} & incoming) or rows is None and c.execute(
                'SELECT 1 FROM jobs WHERE job_key IN (?,?)', (job_key(alias), job_key(target))).fetchone()):
            bind(c, alias, target, evidence=['reviewed_official_descriptions', *hashes])


def endpoint(url):
    try:
        p = urlsplit(url or '')
        platform, pattern = PLATFORMS.get(p.hostname, (None, None))
        if not platform or p.scheme != 'https' or p.netloc.lower() != p.hostname:
            return None
        if len(url) > 2000 or any(ord(ch) <= 32 or ord(ch) == 127 for ch in url):
            return None
        path = pattern.fullmatch(p.path)
        if path:
            return platform, f'https://{p.hostname}{path[1]}'
    except (AttributeError, TypeError, ValueError):
        return None


def bind(c, alias, target, *, evidence):
    """Publish the identity and reconcile history together, or keep both separate."""
    a, b = endpoint(alias), endpoint(target)
    if not a or not b or a[0] == b[0]:
        raise ValueError('Cross-platform aliases require two public ATS postings')
    raw, canonical = job_key(a[1]), posting_key(b[1], c)
    if posting_key(a[1], c) == canonical:
        return 'known'
    # A redirect never reassigns an existing identity group or forms a chain.
    if equivalent_keys(raw, c) != (raw,):
        return 'identity_conflict'
    c.execute('SAVEPOINT cross_platform_alias')
    digest = hashlib.sha256(json.dumps([a[1], b[1], evidence]).encode()).hexdigest()
    now = time.time()
    c.execute('INSERT INTO official_posting_aliases VALUES(?,?,?,?,?)',
              (raw, canonical, b[1], digest, now))
    report = consolidate(c, False, keys={canonical})
    if report['held']:
        c.execute('ROLLBACK TO cross_platform_alias')
    elif report['details']:
        c.execute("INSERT INTO audit(job_id,event,actor,created,payload) VALUES(?,'cross_platform_posting_verified','jobs-admin',?,?)",
                  (report['details'][0]['canonical_id'],
                   now, json.dumps({'alias': a[1], 'target': b[1], 'evidence': evidence})))
    c.execute('RELEASE cross_platform_alias')
    return 'held' if report['held'] else 'verified'


async def check_redirects(store, client, rows):
    """Check bounded, first-party job URLs before their source snapshot is written."""
    now = time.time()
    incoming = [(r['kind'], normalize_company(r['company']), t)
                for r in rows if (t := endpoint(r.get('apply_url')))]
    if not incoming:
        return []
    scopes = {(kind, company) for kind, company, _ in incoming}
    by_scope = {}
    url_scopes = {}
    with store.connect(read_only=True) as c:
        # Restrict the indexed lookup before reading observation JSON. The
        # same employer may have many roles but only one incoming scope.
        prior = c.execute('''SELECT b.kind,b.company_key,json_extract(o.payload,'$.apply_url')
            FROM json_each(?) i CROSS JOIN board_jobs b
            ON b.kind=json_extract(i.value,'$[0]') AND b.company_key=json_extract(i.value,'$[1]')
            JOIN observations o ON o.job_id=b.job_id
            JOIN applications a ON a.job_id=b.job_id
            WHERE (o.present=1 AND b.active=1) OR a.attempted_at IS NOT NULL OR a.confirmed_at IS NOT NULL''',
            (json.dumps(list(scopes)),))
        candidates = set(incoming)
        for kind, company, url in prior:
            if (kind, company) in scopes and (t := endpoint(url)):
                candidates.add((kind, company, t))
        for kind, company, (platform, url) in candidates:
            by_scope.setdefault((kind, company), set()).add((platform, url))
            url_scopes.setdefault(url, set()).add((kind, company))
        checks = {r[0]: (r[1], r[2]) for r in c.execute('SELECT * FROM cross_platform_redirect_checks')}
        due = {}
        for platform, url in {(platform, url) for _, _, (platform, url) in candidates}:
            peers = sorted({other_url for scope in url_scopes[url] for other, other_url in by_scope[scope]
                            if other != platform})
            if not peers or posting_key(url, c) != job_key(url):
                continue
            digest = hashlib.sha256(json.dumps(peers).encode()).hexdigest()
            last_peers, next_check = checks.get(url, ('', 0))
            # A newly listed peer can be the destination of an old URL that
            # returned 200 during its last check.
            if digest != last_peers or next_check <= now:
                due[url] = (platform, digest, next_check if digest == last_peers else 0)
    semaphore = asyncio.Semaphore(4)

    async def check(url):
        platform, digest, _ = due[url]
        async with semaphore:
            try:
                async with asyncio.timeout(10):
                    async with client.stream('GET', url, follow_redirects=False, timeout=5) as response:
                        code = response.status_code
                        target = endpoint(response.headers.get('location')) if code in (301, 308) else None
                    if target and target[0] != platform and url_scopes[url] & url_scopes.get(target[1], set()):
                        async with client.stream('GET', target[1], follow_redirects=False, timeout=5) as response:
                            if response.status_code == 200:
                                return url, target[1], code, digest, now + CHECK_INTERVAL
                    retry = code in (403, 429) or code >= 500 or target is not None
                    return url, None, code, digest, now + (RETRY_INTERVAL if retry else CHECK_INTERVAL)
            except (TimeoutError, httpx.HTTPError):
                return url, None, None, digest, now + RETRY_INTERVAL

    return await asyncio.gather(*(check(url) for url in sorted(due, key=lambda url: (due[url][2], url))[:LIMIT]))


def apply_redirects(c, redirects):
    for alias, target, code, peers, next_check in redirects:
        if target:
            bind(c, alias, target, evidence=['official_permanent_redirect', code])
        c.execute('INSERT OR REPLACE INTO cross_platform_redirect_checks VALUES(?,?,?)', (alias, peers, next_check))
