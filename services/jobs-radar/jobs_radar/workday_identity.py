"""Resolve public Workday postings from first-party CXS responses.

Only this server-side reader registers identities. Feed/page supplied metadata
cannot establish equivalence. Original application and receipt IDs stay intact.
"""
import asyncio
import hashlib
import json
import re
import time
from urllib.parse import quote, unquote, urlsplit

import httpx


SHARED_HOST = re.compile(r'wd[0-9]+\.myworkdaysite\.com')
SHARED_SITE = re.compile(
    r'^/(?:[a-z]{2}-[A-Z]{2}/)?recruiting/([a-z0-9][a-z0-9-]*)/([A-Za-z0-9_-]+)/job/'
)


def requisition_key(parts):
    """The URL's requisition is case-insensitive within its Workday tenant."""
    return json.dumps([*parts[:-1], parts[-1].upper()], separators=(',', ':'))


def legacy_shared_key(key):
    """Recover the key used before shared Workday hosts carried a tenant."""
    parts = json.loads(key) if key else []
    if len(parts) == 4 and parts[1] == 'workday' and SHARED_HOST.fullmatch(parts[0]):
        return json.dumps([*parts[:2], parts[-1]], separators=(',', ':'))
    return None


def migrate_shared_keys(c):
    """Scope stored discovery and application keys using their original URLs."""
    from .job_match import job_key

    marker = 'workday-shared-tenant-keys-v1'
    if c.execute('SELECT 1 FROM schema_migrations WHERE name=?', (marker,)).fetchone():
        return
    prefix = '["wd%.myworkdaysite.com","workday",%'
    jobs = {}
    updated_jobs = updated_apps = 0
    for jid, old, record_url in c.execute('''SELECT j.id,j.job_key,json_extract(a.record,'$.jobLink')
        FROM jobs j LEFT JOIN applications a ON a.job_id=j.id WHERE j.job_key LIKE ?''', (prefix,)).fetchall():
        sources = {job_key(row[0], preserve_workday_case=True) for row in c.execute(
            "SELECT json_extract(payload,'$.apply_url') FROM observations WHERE job_id=?", (jid,))}
        if record_url:
            sources.add(job_key(record_url, preserve_workday_case=True))
        # Older keys can cover several tenants. Do not assign a mixed row to
        # any of them. Fresh collection gives its sources separate identities.
        if len(sources) == 1 and legacy_shared_key(new := next(iter(sources))) == old:
            jobs[jid] = new
            c.execute('UPDATE jobs SET job_key=? WHERE id=?', (new, jid))
            updated_jobs += 1
    for jid, old, record_url in c.execute('''SELECT job_id,job_key,json_extract(record,'$.jobLink')
        FROM applications WHERE job_key LIKE ?''', (prefix,)).fetchall():
        key = job_key(record_url, preserve_workday_case=True) if record_url else jobs.get(jid)
        if key and legacy_shared_key(key) == old:
            c.execute('UPDATE applications SET job_key=? WHERE job_id=?', (key, jid))
            updated_apps += 1
    c.execute('INSERT INTO schema_migrations VALUES(?,?,?)',
              (marker, time.time(), json.dumps({'jobs': updated_jobs, 'applications': updated_apps})))


def migrate_requisition_case(c):
    from .application_records import reconcile
    from .job_duplicates import consolidate
    from .job_match import job_index
    from .verified_postings import canonical_key

    marker = 'workday-requisition-case-v1'
    if c.execute('SELECT 1 FROM schema_migrations WHERE name=?', (marker,)).fetchone():
        return
    # Preserve CXS evidence under its original spelling for existing clients.
    # Register its normalized key under the same verified official identity.
    affected = set()
    for row in c.execute('SELECT * FROM workday_postings ORDER BY checked_at').fetchall():
        new = requisition_key(json.loads(row['raw_key']))
        if new != row['raw_key']:
            latest = c.execute('SELECT canonical_key,checked_at FROM workday_postings WHERE raw_key=?', (new,)).fetchone()
            if not latest or latest['canonical_key'] != row['canonical_key'] or latest['checked_at'] < row['checked_at']:
                register(c, {**dict(row), 'raw_key': new})
            affected.add(new)
    for table in ('jobs', 'applications'):
        rows = c.execute(f"""SELECT DISTINCT job_key FROM {table}
            WHERE job_key LIKE '%,"workday",%'""").fetchall()
        for old, in rows:
            parts = json.loads(old)
            if parts[1] != 'workday' or len(parts) not in (3, 4):
                continue  # The CXS @official key carries the exact official ID.
            new = requisition_key(parts)
            if new != old:
                c.execute(f'UPDATE {table} SET job_key=? WHERE job_key=?', (new, old))
                affected.add(new)
    if affected:
        keys = {canonical_key(key, c) for key in affected}
        consolidate(c, False, keys=keys)
        index = job_index(c)
        ids = {jid for key in keys for jid in index.get(key, ())}
        reconcile(c, ids, index=index)
    c.execute('INSERT INTO schema_migrations VALUES(?,?,?)',
              (marker, time.time(), json.dumps({'normalized_keys': len(affected)})))


def initialize(c):
    c.executescript('''
        CREATE TABLE IF NOT EXISTS workday_postings(
            raw_key TEXT PRIMARY KEY, canonical_key TEXT NOT NULL, url TEXT NOT NULL,
            cxs_url TEXT NOT NULL, posting_id TEXT NOT NULL, title TEXT NOT NULL,
            response_sha256 TEXT NOT NULL, checked_at REAL NOT NULL);
        CREATE INDEX IF NOT EXISTS workday_postings_canonical ON workday_postings(canonical_key);
        CREATE TABLE IF NOT EXISTS workday_posting_checks(
            url TEXT PRIMARY KEY, checked_at REAL NOT NULL, result TEXT NOT NULL);
    ''')


def endpoint(url):
    """Derive an HTTPS endpoint on an exact Workday-owned tenant host.

    Locale, source parameters and /apply tails are display/navigation details.
    Posting suffixes are preserved. Never follow a source-provided redirect.
    """
    try:
        p = urlsplit(url)
        if (p.scheme != 'https' or p.username or p.password or p.port not in (None, 443)
                or len(url) > 4096 or any(ord(ch) <= 32 for ch in url)):
            return None
        host = (p.hostname or '').lower()
        match = re.fullmatch(r'([a-z0-9][a-z0-9-]*)\.wd\d+\.myworkdayjobs\.com', host)
        shared = SHARED_SITE.match(p.path) if SHARED_HOST.fullmatch(host) else None
        parts = p.path.strip('/').split('/')
        if shared:
            tenant, site = shared.groups()
            path = p.path[shared.end():].split('/')[:2]
            public_path = f'/recruiting/{tenant}/{site}/job/'
            official_host = f'{tenant}.{host.split(".")[0]}.myworkdayjobs.com'
        elif match:
            tenant = match[1]
            if parts and re.fullmatch(r'[a-z]{2}-[A-Z]{2}', parts[0]):
                parts = parts[1:]
            if len(parts) < 4 or parts[1] != 'job':
                return None
            site, path = parts[0], parts[2:4]
            public_path = f'/{site}/job/'
            official_host = host
        else:
            return None
        if len(path) != 2 or not all(re.fullmatch(r'[A-Za-z0-9_-]+', part) for part in (tenant, site)):
            return None
        decoded = [unquote(part) for part in path]
        if any(not part or part in ('.', '..') or '/' in part or '\\' in part
               or any(ord(ch) < 32 for ch in part) for part in decoded):
            return None
        from .job_match import job_key
        raw = job_key(url)
        if not raw:
            return None
        cxs = f'https://{host}/wday/cxs/{tenant}/{site}/job/' + '/'.join(quote(part, safe='-_,') for part in decoded)
        return dict(raw_key=raw, tenant_host=official_host, tenant=tenant,
                    url=f'https://{host}{public_path}' + '/'.join(path), cxs_url=cxs)
    except (TypeError, ValueError):
        return None


def official_key(target, req):
    return json.dumps([target['tenant_host'], 'workday', '@official', target['tenant'], req], separators=(',', ':'))


async def fetch(client, target):
    async with client.stream('GET', target['cxs_url'], follow_redirects=False, timeout=10,
                             headers={'Accept': 'application/json'}) as response:
        response.raise_for_status()
        if response.status_code != 200:
            raise ValueError('workday_response_status')
        data = bytearray()
        async for chunk in response.aiter_bytes():
            data.extend(chunk)
            if len(data) > 1024 * 1024:
                raise ValueError('workday_response_size')
    info = json.loads(data).get('jobPostingInfo')
    if not isinstance(info, dict):
        raise ValueError('workday_posting_missing')
    req, posting, title = (info.get(k) for k in ('jobReqId', 'id', 'title'))
    if (not isinstance(req, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,199}', req)
            or not isinstance(posting, str) or not re.fullmatch(r'[A-Za-z0-9-]{1,128}', posting)
            or not isinstance(title, str) or not 1 <= len(title.strip()) <= 1000):
        raise ValueError('workday_posting_invalid')
    # Separate namespace: an unfetched URL ending in jobReqId is not proof.
    canonical = official_key(target, req)
    return {**target, 'canonical_key': canonical, 'posting_id': posting,
            'title': title, 'response_sha256': hashlib.sha256(data).hexdigest(), 'checked_at': time.time()}


def register(c, evidence):
    from .verified_postings import _CANONICAL
    legacy = _CANONICAL.get(evidence['raw_key'])
    official = json.loads(evidence['canonical_key'])
    if legacy and json.loads(legacy)[-1] != official[-1]:
        raise ValueError('workday_identity_changed')
    old = c.execute('SELECT canonical_key FROM workday_postings WHERE raw_key=?', (evidence['raw_key'],)).fetchone()
    if old and old[0] != evidence['canonical_key']:
        # A changed/reused URL needs review; never silently reassign histories.
        raise ValueError('workday_identity_changed')
    c.execute('''INSERT INTO workday_postings VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(raw_key) DO UPDATE SET url=excluded.url,cxs_url=excluded.cxs_url,
        posting_id=excluded.posting_id,title=excluded.title,
        response_sha256=excluded.response_sha256,checked_at=excluded.checked_at''',
        tuple(evidence[k] for k in ('raw_key', 'canonical_key', 'url', 'cxs_url',
                                    'posting_id', 'title', 'response_sha256', 'checked_at')))


async def refresh(store, client, known=None, *, limit=200, urls=None, force=False,
                  budget=120, sleep=asyncio.sleep, ready_boards=None):
    """Bounded incremental reconciliation of all known Workday posting URLs.

    Successful reads are cached for seven days; failures retry after six hours.
    Requests happen outside database transactions. Identity failures leave the
    original postings available and distinct, without failing source collection.
    """
    if not 1 <= limit <= 1000:
        raise ValueError('Workday identity limit must be 1..1000')
    if force and not urls:
        raise ValueError('Force requires explicit posting URLs')
    now = time.time()
    with store.connect() as c:
        if known is None:
            from .identity import posting_urls
            known = posting_urls(c)
        checks = {r['url']: dict(r) for r in c.execute('SELECT * FROM workday_posting_checks')}
        bound = dict(c.execute('SELECT raw_key,canonical_key FROM workday_postings'))
    requested = set(urls) if urls is not None else None
    from .phenom_identity import route
    targets, groups, boards = {}, {}, {}
    for url, seen in known.items():
        if requested is not None and url not in requested:
            continue
        if not (target := endpoint(url)):
            if board := route(url):
                boards.setdefault((board[0], board[1].upper()), {})[url] = seen
            continue
        raw = target['raw_key']
        # A similar suffix is only a scheduling hint. Each route still has
        # to independently publish the same tenant and CXS jobReqId.
        req = re.sub(r'(?<=\d)-[0-9]{1,3}$', '', json.loads(raw)[-1])
        group = (target['tenant_host'], req)
        groups.setdefault(group, set()).add(bound.get(raw, raw))
        targets[target['cxs_url']] = {**target, 'first_seen': seen, 'group': group}
    due = [t for t in targets.values() if force or t['cxs_url'] not in checks or now - checks[t['cxs_url']]['checked_at'] >=
           (7 * 86400 if checks[t['cxs_url']]['result'] == 'verified' else 6 * 3600)]
    # Spend the scarce CXS budget on uncovered matches first. Within
    # each class new routes precede retries, then oldest retries go first.
    def priority(t):
        prior = checks.get(t['cxs_url'])
        peer = (len(groups[t['group']]) > 1 or (t['tenant'], t['group'][1]) in boards)
        return (not (peer and t['raw_key'] not in bound), bool(prior),
                prior['checked_at'] if prior else -t['first_seen'], t['cxs_url'])

    due.sort(key=priority)
    # CXS throttles across tenants. Share the job reader's pacing policy,
    # and leave rate-limited or unvisited URLs eligible for the next run.
    # Reads and waits hold no database transaction.
    from .job_details import LIMITED_WAIT, MAX_LIMITED, WORKDAY_PACE, wait_seconds
    # A scheduled collection has other work after identity checks. An
    # explicit administrative backfill can wait for its whole selected set.
    deadline = time.monotonic() + budget if budget is not None and urls is None else None
    results, delay, pace, limited = [], 0, WORKDAY_PACE, 0
    for target in due[:limit]:
        if deadline is not None and time.monotonic() + delay >= deadline:
            break
        if delay:
            await sleep(delay)
        delay = pace
        try:
            async with asyncio.timeout(15):
                evidence = await fetch(client, target)
        except httpx.HTTPStatusError as error:
            if error.response.status_code == 429:
                limited += 1
                if limited >= MAX_LIMITED:
                    break
                # One successful request after a pause does not mean the
                # shared quota has recovered for another burst.
                delay = max(pace, wait_seconds(error.response.headers.get('Retry-After')))
                pace = max(pace, min(LIMITED_WAIT, delay))
                continue
            evidence = None
        except (TimeoutError, httpx.HTTPError, ValueError, TypeError, AttributeError):
            evidence = None
        results.append((target, evidence, None if evidence else 'unavailable'))

    verified = failed = conflicts = 0
    with store.connect(True) as c:
        for target, evidence, error in results:
            if evidence:
                try:
                    register(c, evidence)
                    if ready_boards is not None and target['raw_key'] not in bound:
                        official = json.loads(evidence['canonical_key'])
                        ready_boards.update(boards.get((target['tenant'], official[-1].upper()), {}))
                    verified += 1
                except ValueError:
                    error = 'identity_conflict'
                    conflicts += 1
            else:
                failed += 1
            c.execute('INSERT OR REPLACE INTO workday_posting_checks VALUES(?,?,?)',
                      (target['cxs_url'], now, error or 'verified'))
        from .job_duplicates import reconcile_postings
        keys = {r[0] for r in c.execute('SELECT DISTINCT canonical_key FROM workday_postings')}
        merged = reconcile_postings(c, keys)
    return dict(checked=len(results) + limited, verified=verified, unavailable=failed, conflicts=conflicts,
                limited=limited, remaining=len(due) - len(results), merged=merged['mergeable'], held=merged['held'])
