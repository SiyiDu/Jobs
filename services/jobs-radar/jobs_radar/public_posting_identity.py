"""Read posting identities from public job pages and provider endpoints.

URL suffixes, employer names and matching titles are not identity evidence.
Each provider publishes its own evidence. The existing alias registry joins
sources that the provider confirms belong to the same posting.
"""
import asyncio
import hashlib
import ipaddress
import json
import re
import socket
import time
from html.parser import HTMLParser
from urllib.parse import parse_qs, urlsplit, urljoin

import httpx

from . import dover_identity, greenhouse_identity, pinpoint_identity, workable_identity
from .job_match import job_key, job_index


def initialize(c):
    c.execute('''CREATE TABLE IF NOT EXISTS public_posting_checks(
        url TEXT PRIMARY KEY,checked_at REAL NOT NULL,result TEXT NOT NULL)''')


def target(url):
    try:
        p = urlsplit(url)
        host = (p.hostname or '').lower()
        if (p.scheme != 'https' or p.username or p.password or p.port not in (None, 443)
                or len(url) > 4096 or any(ord(ch) <= 32 for ch in url)):
            return None
        if host in {dover_identity.HOST, dover_identity.LEGACY}:
            if not (posting := dover_identity.route(url)):
                return None
            raw, number = posting
            return dict(raw_key=raw, kind='dover', number=number, url=dover_identity.ENDPOINT + number)
        if number := greenhouse_identity.unscoped(url):
            legacy = greenhouse_identity.legacy_url(number)
            return dict(raw_key=job_key(legacy), kind='greenhouse', number=number, url=legacy)
        if host == workable_identity.HOST:
            if not (number := workable_identity.short_posting(url)):
                return None
            short = workable_identity.short_url(number)
            return dict(raw_key=job_key(short), kind='workable', number=number, url=short)
        if posting := pinpoint_identity.route(p):
            url = f'https://{host}{p.path.rstrip("/")}'
            return dict(raw_key=job_key(url), kind='pinpoint', number=posting['number'], url=url)
        raw = job_key(url)
        if not raw:
            return None
        parts = json.loads(raw)
        if parts[:2] == ['jobs.apple.com', 'apple']:
            return dict(raw_key=raw, kind='apple', number=parts[2],
                        url=f'https://jobs.apple.com/en-us/details/{parts[2]}')
        match = re.fullmatch(r'/jobs/(\d+)(?:/[^/?]*)*(?:/)?', p.path)
        if not match:
            return None
        number = match[1]
        if re.fullmatch(r'[a-z0-9][a-z0-9-]*\.icims\.com', host):
            return dict(raw_key=raw, kind='icims', number=number,
                        url=f'https://{host}/jobs/{number}/job?in_iframe=1')
        if (parse_qs(p.query).get('icims') == ['1'] and
                re.fullmatch(r'(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}', host)):
            return dict(raw_key=raw, kind='icims_custom', number=number,
                        url=f'https://{host}/jobs/{number}?icims=1')
    except (TypeError, ValueError):
        pass
    return None


class Page(HTMLParser):
    def __init__(self, text):
        super().__init__()
        self.scripts, self.styles, self.buffer = [], [], None
        self.head_links, self.structured = {}, []
        self.in_head = self.is_jsonld = False
        self.feed(text)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'script':
            self.buffer = []
            self.is_jsonld = attrs.get('type') == 'application/ld+json'
        if tag == 'head':
            self.in_head = True
        if tag == 'link' and self.in_head:
            if attrs.get('rel') == 'canonical':
                self.head_links.setdefault('canonical', []).append(attrs.get('href', ''))
            if attrs.get('rel') == 'alternate' and attrs.get('type') == 'application/rss+xml':
                self.head_links.setdefault('rss', []).append(attrs.get('href', ''))
        if tag == 'link' and attrs.get('rel') == 'stylesheet':
            self.styles.append(attrs.get('href', ''))

    def handle_data(self, data):
        if self.buffer is not None:
            self.buffer.append(data)

    def handle_endtag(self, tag):
        if tag == 'script' and self.buffer is not None:
            source = ''.join(self.buffer)
            self.scripts.append(source)
            if self.is_jsonld:
                self.structured.append(source)
            self.buffer = None
        if tag == 'head':
            self.in_head = False


def assignment(page, pattern):
    values = []
    for script in page.scripts:
        for match in re.finditer(pattern, script):
            value, _ = json.JSONDecoder().raw_decode(script[match.end():].lstrip())
            values.append(value)
    if len(values) != 1 or not isinstance(values[0], dict):
        raise ValueError('posting_identity_missing')
    return values[0]


def apple_identity(page, request):
    positions = []
    def walk(value):
        if isinstance(value, dict):
            if 'positionId' in value:
                positions.append(value)
            for item in value.values():
                walk(item)
        elif isinstance(value, list):
            for item in value:
                walk(item)
    for script in page.scripts:
        for match in re.finditer(r'JSON\.parse\(\s*("(?:\\.|[^"\\])*")\s*\)', script):
            walk(json.loads(json.loads(match[1])))
    if len(positions) != 1:
        raise ValueError('posting_identity_ambiguous')
    job = positions[0]
    position = job.get('positionId')
    if (not isinstance(position, str) or not re.fullmatch(r'\d{5,20}', position)
            or request['number'].split('-')[0] != position
            or job.get('jobNumber') != request['number'] or not job.get('reqId')
            or not job.get('postingTitle')):
        raise ValueError('posting_identity_mismatch')
    return json.dumps(['jobs.apple.com', 'apple', '@official', position], separators=(',', ':'))


def icims_identity(page, request):
    job = assignment(page, r'\bvar\s+icimsSD\s*=\s*').get('job', {})
    tenants = set()
    for style in page.styles:
        parsed = urlsplit(style)
        if parsed.scheme != 'https' or not re.fullmatch(r'cdn\d+\.icims\.com', parsed.hostname or ''):
            continue
        match = re.search(r'/([a-z0-9-]+\.icims\.com)/icims2/servlet/icims2$', parsed.path)
        query = parse_qs(parsed.query)
        if match and query.get('module') == ['AppInert'] and query.get('action') == ['renderDynamicPortalCss']:
            tenants.add(match[1])
    if (len(tenants) != 1 or str(job.get('jid')) != request['number'] or not job.get('title')
            or request['raw_key'] not in {job_key(x.get('url')) for x in job.get('jobUrls', [])}):
        raise ValueError('posting_identity_mismatch')
    return json.dumps(['icims.com', 'icims', '@official', tenants.pop(), request['number']], separators=(',', ':'))


async def public_host(host):
    addresses = await asyncio.get_running_loop().getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    if not addresses or any(not ipaddress.ip_address(item[4][0]).is_global for item in addresses):
        raise ValueError('posting_host_not_public')


async def fetch(client, request):
    kind = request['kind']
    if kind == 'icims_custom':
        await public_host(urlsplit(request['url']).hostname)
    url = request['url']
    accept = 'application/json' if kind == 'dover' else 'text/html'
    for hop in range(4):
        async with client.stream('GET', url, follow_redirects=False, timeout=10,
                                 headers={'Accept': accept}) as response:
            if response.status_code in {301, 302, 303, 307, 308}:
                if hop == 0 and kind == 'pinpoint':
                    location = response.headers.get('location')
                    canonical, keys = pinpoint_identity.redirect(request, response.status_code, location)
                    proof = json.dumps([response.status_code, url, location]).encode()
                    return dict(raw_keys=keys, canonical_key=canonical, endpoint=url,
                                response_sha256=hashlib.sha256(proof).hexdigest(), checked_at=time.time())
                if hop == 0 and kind == 'workable':
                    url = workable_identity.permanent_redirect(url, response.status_code,
                                                                response.headers.get('location'))
                    continue
                if hop == 0 and kind == 'greenhouse':
                    url = greenhouse_identity.scoped_redirect(response.headers.get('location'), response.status_code,
                                                                request['number'])
                    continue
                destination = urljoin(url, response.headers.get('location', ''))
                next_target = target(destination)
                # Apple adds a title slug to its short public details URL.
                # Navigation may not change the host, posting or public route.
                if (hop == 3 or kind != 'apple' or not next_target
                        or next_target['raw_key'] != request['raw_key']
                        or not re.match(r'^/[a-z]{2}-[a-z]{2}/details/', urlsplit(destination).path)):
                    raise ValueError('posting_redirect_identity')
                url = destination
                continue
            if response.status_code != 200:
                raise ValueError('posting_response_status')
            if kind == 'greenhouse' and hop == 0:
                raise ValueError('posting_redirect_identity')
            body = bytearray()
            async for chunk in response.aiter_bytes():
                body.extend(chunk)
                if len(body) > 4 * 1024 * 1024:
                    raise ValueError('posting_response_size')
            break
    if kind == 'dover':
        canonical, keys = dover_identity.evidence(body, request['number'])
    elif kind == 'workable':
        canonical, keys = workable_identity.evidence(body, request['number'], url)
    elif kind == 'greenhouse':
        document = assignment(Page(body.decode('utf-8')), r'\bwindow\.__remixContext\s*=\s*')
        canonical, keys = greenhouse_identity.evidence(document, url, request['number'])
    elif kind == 'pinpoint':
        canonical, keys = pinpoint_identity.evidence(Page(body.decode('utf-8')), request)
    else:
        keys = None
    if keys is not None:
        return dict(raw_keys=keys, canonical_key=canonical, endpoint=url,
                    response_sha256=hashlib.sha256(body).hexdigest(), checked_at=time.time())
    page = Page(body.decode('utf-8'))
    if request['kind'] == 'apple':
        canonical = apple_identity(page, request)
    elif request['kind'] == 'icims':
        canonical = icims_identity(page, request)
    else:
        # A custom careers page must embed its own sole posting and its iCIMS
        # apply link. Fetch that exact platform posting too, never the login.
        job = assignment(page, r'\bwindow\.jobDescriptionConfig\s*=\s*').get('job', {})
        linked = target(job.get('apply_url'))
        if (str(job.get('slug')) != request['number'] or job.get('ats_code') != 'icims'
                or not linked or linked['kind'] != 'icims' or linked['number'] != request['number']):
            raise ValueError('posting_identity_mismatch')
        evidence = await fetch(client, linked)
        canonical = evidence['canonical_key']
        body.extend(evidence['response_sha256'].encode())
    return dict(raw_key=request['raw_key'], canonical_key=canonical, endpoint=url,
                response_sha256=hashlib.sha256(body).hexdigest(), checked_at=time.time())


def register(c, evidence):
    raw, canonical = evidence['raw_key'], evidence['canonical_key']
    old = c.execute('SELECT canonical_key FROM official_posting_aliases WHERE raw_key=?', (raw,)).fetchone()
    if old and old[0] != canonical:
        raise ValueError('posting_identity_changed')
    # Existing groups resolve in one hop. Do not turn another group's
    # canonical Greenhouse route into a second redirect.
    if greenhouse_identity.official(canonical) and c.execute(
            'SELECT 1 FROM official_posting_aliases WHERE canonical_key=? AND raw_key<>?', (raw, raw)).fetchone():
        raise ValueError('posting_identity_already_canonical')
    c.execute('''INSERT INTO official_posting_aliases VALUES(?,?,?,?,?)
        ON CONFLICT(raw_key) DO UPDATE SET checked_at=excluded.checked_at,
        endpoint=excluded.endpoint,response_sha256=excluded.response_sha256''',
        tuple(evidence[k] for k in ('raw_key', 'canonical_key', 'endpoint', 'response_sha256', 'checked_at')))


async def refresh(store, client, *, limit=200, urls=None, force=False):
    if not 1 <= limit <= 1000:
        raise ValueError('Public identity limit must be 1..1000')
    if force and not urls:
        raise ValueError('Force requires explicit posting URLs')
    now = time.time()
    with store.connect() as c:
        from .identity import observed_urls
        known = observed_urls(c)
        # A receipt may arrive before the job is ever in a feed. Dover and
        # legacy Greenhouse embeds can each verify their first-party route.
        for url, seen in c.execute('''SELECT json_extract(record,'$.jobLink'),updated
                FROM applications WHERE record IS NOT NULL AND
                (job_key LIKE '["jobs.dover.com",%' OR job_key LIKE '["app.dover.io","exact","/apply/job/%'
                 OR job_key LIKE '["job-boards.greenhouse.io","greenhouse_embed",%')'''):
            if dover_identity.route(url) or greenhouse_identity.unscoped(url):
                known.setdefault(url, seen)
        checks = {r['url']: dict(r) for r in c.execute('SELECT * FROM public_posting_checks')}
        bound = {r[0] for r in c.execute('SELECT raw_key FROM official_posting_aliases')}
    selected_urls = set(urls) if urls is not None else None
    targets = {}
    for url, seen in known.items():
        if selected_urls is not None and url not in selected_urls:
            continue
        request = target(url)
        if request:
            group = targets.setdefault(request['url'], dict(request=request, raw_keys=set(), first_seen=seen))
            group['raw_keys'].add(request['raw_key'])
            group['first_seen'] = min(group['first_seen'], seen)
    due = [value for url, value in targets.items() if force or url not in checks or
           (checks[url]['result'] == 'verified' and value['request']['kind'] != 'dover'
            and not value['raw_keys'] <= bound) or
           now - checks[url]['checked_at'] >= (7 * 86400 if checks[url]['result'] == 'verified' else 6 * 3600)]
    due.sort(key=lambda g: (g['request']['url'] in checks,
                           checks[g['request']['url']]['checked_at'] if g['request']['url'] in checks else -g['first_seen'],
                           g['request']['url']))
    semaphore = asyncio.Semaphore(4)
    async def read(group):
        async with semaphore:
            try:
                async with asyncio.timeout(25):
                    return group, await fetch(client, group['request'])
            except (TimeoutError, httpx.HTTPError, ValueError, TypeError, AttributeError, OSError, RecursionError):
                return group, None
    results = await asyncio.gather(*(read(g) for g in due[:limit]))
    verified = conflicts = 0
    with store.connect(True) as c:
        for group, evidence in results:
            error = None
            endpoint = group['request']['url']
            previous = c.execute('SELECT checked_at,result FROM public_posting_checks WHERE url=?', (endpoint,)).fetchone()
            if previous and previous['checked_at'] > now:
                continue
            if evidence:
                c.execute('SAVEPOINT posting_identity')
                try:
                    for key in sorted(evidence.get('raw_keys', group['raw_keys'])):
                        register(c, {**evidence, 'raw_key': key})
                    verified += 1
                except ValueError:
                    c.execute('ROLLBACK TO posting_identity')
                    error = 'identity_conflict'
                    conflicts += 1
                finally:
                    c.execute('RELEASE posting_identity')
            elif group['request']['kind'] == 'dover' and previous and previous['result'] == 'identity_conflict':
                # An outage is not new evidence that settles a disputed employer.
                error = 'identity_conflict'
            c.execute('INSERT OR REPLACE INTO public_posting_checks VALUES(?,?,?)',
                      (endpoint, now, error or ('verified' if evidence else 'unavailable')))
        from .job_duplicates import consolidate
        can_reattach = (dover_identity.official, greenhouse_identity.official)
        roots = {r[0] for r in c.execute('SELECT DISTINCT canonical_key FROM official_posting_aliases')}
        reattach = {key for key in roots if any(matches(key) for matches in can_reattach)}
        keys = reattach | {key for key in roots
                if workable_identity.official(key) or pinpoint_identity.official(key)
                or json.loads(key)[:3] in (
                    ['jobs.apple.com', 'apple', '@official'], ['icims.com', 'icims', '@official'])}
        merged = consolidate(c, False, keys=keys)
        # Consolidation moves discovery sources but never external applications.
        # Attach an existing record only after one listed identity remains.
        if reattach:
            from .application_records import reconcile
            index = job_index(c)
            ids = {jid for key in reattach for jid in index.get(key, ())}
            if ids:
                reconcile(c, ids, index=index)
    return dict(checked=len(results), verified=verified, unavailable=len(results)-verified-conflicts,
                conflicts=conflicts, remaining=max(0, len(due)-limit),
                merged=merged['mergeable'], held=merged['held'])
