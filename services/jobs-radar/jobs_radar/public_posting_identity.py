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
from urllib.parse import parse_qs, urlencode, urlsplit, urljoin

import httpx

from . import dover_identity, greenhouse_identity, phenom_identity, pinpoint_identity, posting_candidates, workable_identity
from .posting_keys import TRACKING, job_key, workday_endpoint, workday_official_key


def initialize(c):
    c.execute('''CREATE TABLE IF NOT EXISTS public_posting_checks(
        url TEXT PRIMARY KEY,checked_at REAL NOT NULL,result TEXT NOT NULL)''')
    c.execute('''CREATE TABLE IF NOT EXISTS greenhouse_detail_guards(
        short_url TEXT PRIMARY KEY,short_key TEXT NOT NULL,canonical_key TEXT NOT NULL,
        detail_url TEXT NOT NULL,response_sha256 TEXT NOT NULL,checked_at REAL NOT NULL)''')
    c.execute('CREATE INDEX IF NOT EXISTS greenhouse_guard_url ON greenhouse_detail_guards(detail_url)')


def target(url, *, paired_icims=False):
    try:
        p = urlsplit(url)
        host = (p.hostname or '').lower()
        if (p.scheme != 'https' or p.username or p.password or p.port not in (None, 443)
                or len(url) > 4096 or any(ord(ch) <= 32 for ch in url)):
            return None
        if (host == 'jobs.nvidia.com' and (position := re.fullmatch(r'/careers/job/([1-9]\d{0,19})/?', p.path))
                and not p.fragment and all(TRACKING.fullmatch(key) for key in parse_qs(p.query, keep_blank_values=True))):
            number = position[1]
            detail = f'https://{host}/careers/job/{number}'
            query = urlencode({'position_id': number, 'domain': 'nvidia.com', 'hl': 'en-US'})
            return dict(kind='eightfold_workday', raw_key=job_key(detail), number=number, detail=detail,
                        url=f'https://{host}/api/pcsx/position_details?{query}')
        if host in {dover_identity.HOST, dover_identity.LEGACY, dover_identity.APP}:
            if not (posting := dover_identity.route(url)):
                return None
            raw, number = posting
            return dict(raw_key=raw, kind='dover', number=number, url=dover_identity.ENDPOINT + number)
        if host in {greenhouse_identity.HOST, greenhouse_identity.LEGACY} and (number := greenhouse_identity.unscoped(url)):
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
        if host != 'jobs.apple.com' and not p.path.startswith('/jobs/'):
            return None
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
        if ((paired_icims or parse_qs(p.query).get('icims') == ['1']) and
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


def jobvite_identity(page, request):
    """Different career sites can expose one requisition. Verify both scopes."""
    def one(values):
        if len(values) != 1:
            raise ValueError('posting_identity_ambiguous')
        return values[0]

    def getter(name):
        pattern = rf"\s*function\s+get{name}Id\(\)\s*\{{\s*return '([A-Za-z0-9_-]{{1,100}})';\s*\}}\s*"
        return one([m[1] for script in page.scripts if (m := re.fullmatch(pattern, script))])

    block = one([s for s in page.scripts if ".constant('preloadedData', {" in s])

    def field(name):
        return one(re.findall(rf"^\s*{name}:\s*'([A-Za-z0-9_-]{{1,100}})',\s*$", block, re.M))

    if field('jobId') != request['number'] or field('careersiteName') != request['site']:
        raise ValueError('posting_identity_mismatch')
    return json.dumps(['jobs.jobvite.com', 'jobvite', '@official', getter('Company'), getter('Subsidiary'),
                       field('jobReqId'), request['number']], separators=(',', ':'))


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
    pattern = r'\bvar\s+icimsSD\s*=\s*'
    if any(re.search(pattern, script) for script in page.scripts):
        job = assignment(page, pattern).get('job', {})
        if (str(job.get('jid')) != request['number'] or not job.get('title')
                or request['raw_key'] not in {job_key(x.get('url')) for x in job.get('jobUrls', [])}):
            raise ValueError('posting_identity_mismatch')
    else:
        # Some portals omit the sharing widget. Require one structured
        # posting and the canonical link to agree on the very same route.
        jobs = [job for job in map(json.loads, page.structured)
                if isinstance(job, dict) and job.get('@type') == 'JobPosting']
        canonical = page.head_links.get('canonical', [])
        if (len(jobs) != 1 or len(canonical) != 1 or not jobs[0].get('title')
                or jobs[0].get('url') != canonical[0] or not greenhouse_identity.https_page(canonical[0])
                or job_key(canonical[0]) != request['raw_key']):
            raise ValueError('posting_identity_missing')
    tenants = set()
    for style in page.styles:
        parsed = urlsplit(style)
        if parsed.scheme != 'https' or not re.fullmatch(r'cdn\d+\.icims\.com', parsed.hostname or ''):
            continue
        match = re.search(r'/([a-z0-9-]+\.icims\.com)/icims2/servlet/icims2$', parsed.path)
        query = parse_qs(parsed.query)
        if match and query.get('module') == ['AppInert'] and query.get('action') == ['renderDynamicPortalCss']:
            tenants.add(match[1])
    if len(tenants) != 1:
        raise ValueError('posting_identity_mismatch')
    return json.dumps(['icims.com', 'icims', '@official', tenants.pop(), request['number']], separators=(',', ':'))


async def public_host(host):
    addresses = await asyncio.get_running_loop().getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    if not addresses or any(not ipaddress.ip_address(item[4][0]).is_global for item in addresses):
        raise ValueError('posting_host_not_public')


def eightfold_workday_identity(document, request):
    job = document.get('data', {})
    req = job.get('atsJobId')
    if (document.get('status') != 200 or str(job.get('id')) != request['number']
            or job.get('publicUrl') != request['detail'] or not isinstance(req, str) or not req
            or job.get('displayJobId') != req):
        raise ValueError('eightfold_identity_mismatch')
    link = job.get('positionUserActions', {}).get('applyAction', {}).get('applyUrl')
    page = greenhouse_identity.https_page(link)
    if (not page or not page.hostname.endswith('.myworkdayjobs.com') or not page.path.rstrip('/').endswith('/apply')
            or not (workday := workday_endpoint(link)) or workday['tenant'] != 'nvidia'):
        raise ValueError('eightfold_apply_mismatch')
    return workday_official_key(workday, req), workday['raw_key']


async def fetch(client, request, *, icims_fetch=None):
    kind = request['kind']
    if kind in {'icims_custom', 'posting_redirect', 'greenhouse_detail', 'phenom'}:
        await public_host(urlsplit(request['url']).hostname)
    url = request['url']
    final = request
    accept = 'application/json' if kind in {'dover', 'eightfold_workday'} else 'text/html'
    for hop in range(4):
        async with client.stream('GET', url, follow_redirects=False, timeout=10,
                                 headers={'Accept': accept}) as response:
            if response.status_code in {301, 302, 303, 307, 308}:
                if kind in {'posting_redirect', 'greenhouse_detail'}:
                    redirect = greenhouse_identity.detail_redirect if kind == 'greenhouse_detail' else posting_candidates.redirected
                    result = redirect(request, response.status_code, response.headers.get('location'))
                    return dict(result, checked_at=time.time())
                if hop == 0 and kind == 'phenom':
                    url = phenom_identity.localize(url, response.status_code, response.headers.get('location'))
                    continue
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
                if hop == 0 and kind == 'icims_custom':
                    page = urlsplit(destination)
                    if (page.scheme == 'https' and page.netloc == urlsplit(url).netloc and not page.fragment
                            and re.fullmatch(r'/[a-zA-Z0-9_-]+/jobs/' + request['number'] + '/?', page.path)):
                        url = f'https://{page.netloc}{page.path}?icims=1'
                        continue
                    raise ValueError('posting_redirect_identity')
                next_target = target(destination)
                # Apple may permanently expand a position into the full job
                # number. Validate both against the final page's own data.
                if (hop == 3 or kind != 'apple' or not next_target or next_target['kind'] != 'apple'
                        or not (next_target['raw_key'] == final['raw_key'] or
                                response.status_code in (301, 308) and '-' not in final['number']
                                and next_target['number'].split('-')[0] == final['number'])
                        or not re.match(r'^/[a-z]{2}-[a-z]{2}/details/', urlsplit(destination).path)):
                    raise ValueError('posting_redirect_identity')
                final = next_target
                url = destination
                continue
            if kind == 'greenhouse_detail' and response.status_code == 403:
                # No redirect evidence. Only a separate provider check may
                # supply a read-only warning for an existing application.
                break
            if response.status_code != 200 or kind in {'posting_redirect', 'greenhouse_detail'}:
                raise ValueError('posting_response_status')
            if kind == 'greenhouse' and hop == 0:
                raise ValueError('posting_redirect_identity')
            body = bytearray()
            async for chunk in response.aiter_bytes():
                body.extend(chunk)
                if len(body) > 4 * 1024 * 1024:
                    raise ValueError('posting_response_size')
            break
    if kind == 'greenhouse_detail':
        return await fetch(client, greenhouse_identity.board_request(request))
    if kind == 'dover':
        canonical, keys = dover_identity.evidence(body, request['number'])
    elif kind == 'workable':
        canonical, keys = workable_identity.evidence(body, request['number'], url)
    elif kind in {'greenhouse', 'greenhouse_scoped'}:
        document = assignment(Page(body.decode('utf-8')), r'\bwindow\.__remixContext\s*=\s*')
        canonical, keys = greenhouse_identity.evidence(document, url, request['number'], legacy=kind == 'greenhouse',
                                                      observed=request.get('observed', ()))
        if kind == 'greenhouse_scoped' and keys.isdisjoint(request['peers']):
            raise ValueError('posting_identity_mismatch')
        if source := request.get('guard_for'):
            guard = greenhouse_identity.detail_guard(document, source, canonical)
            return dict(guard=guard, canonical_key=canonical, response_sha256=hashlib.sha256(body).hexdigest())
    elif kind in {'phenom', 'eightfold_workday'}:
        if kind == 'phenom':
            page = Page(body.decode('utf-8'))
            data = assignment(page, r'\bphApp\.ddo\s*=\s*')
            canonical, workday, keys = phenom_identity.evidence(page, data, request, url)
        else:
            canonical, workday = eightfold_workday_identity(json.loads(body), request)
            keys = {request['raw_key']}
        return dict(raw_keys=keys, canonical_key=canonical, workday_key=workday, endpoint=url,
                    response_sha256=hashlib.sha256(body).hexdigest(), checked_at=time.time())
    elif kind == 'pinpoint':
        canonical, keys = pinpoint_identity.evidence(Page(body.decode('utf-8')), request)
    else:
        keys = None
    if keys is not None:
        return dict(raw_keys=keys, canonical_key=canonical, endpoint=url,
                    response_sha256=hashlib.sha256(body).hexdigest(), checked_at=time.time())
    page = Page(body.decode('utf-8'))
    if request['kind'] == 'apple':
        canonical = apple_identity(page, final)
    elif request['kind'] == 'jobvite':
        canonical = jobvite_identity(page, request)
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
        evidence = await icims_fetch(linked) if icims_fetch else await fetch(client, linked)
        canonical = evidence['canonical_key']
        final = linked
        body.extend(evidence['response_sha256'].encode())
    return dict(raw_key=request['raw_key'], linked_key=final['raw_key'], canonical_key=canonical, endpoint=url,
                response_sha256=hashlib.sha256(body).hexdigest(), checked_at=time.time())


def register(c, evidence):
    raw, canonical = evidence['raw_key'], evidence['canonical_key']
    old = c.execute('SELECT canonical_key FROM official_posting_aliases WHERE raw_key=?', (raw,)).fetchone()
    if old and old[0] != canonical:
        raise ValueError('posting_identity_changed')
    # Keep every alias one hop from its root, including provider redirects.
    if raw != canonical and c.execute(
            'SELECT 1 FROM official_posting_aliases WHERE canonical_key=? AND raw_key<>?', (raw, raw)).fetchone():
        raise ValueError('posting_identity_already_canonical')
    if c.execute('SELECT 1 FROM official_posting_aliases WHERE raw_key=? AND canonical_key<>?',
                 (canonical, canonical)).fetchone():
        raise ValueError('posting_identity_changed')
    c.execute('''INSERT INTO official_posting_aliases VALUES(?,?,?,?,?)
        ON CONFLICT(raw_key) DO UPDATE SET checked_at=excluded.checked_at,
        endpoint=excluded.endpoint,response_sha256=excluded.response_sha256''',
        tuple(evidence[k] for k in ('raw_key', 'canonical_key', 'endpoint', 'response_sha256', 'checked_at')))


def register_group(c, evidence, keys):
    c.execute('SAVEPOINT posting_identity')
    try:
        for key in sorted(keys):
            register(c, {**evidence, 'raw_key': key})
    except ValueError:
        c.execute('ROLLBACK TO posting_identity')
        raise
    finally:
        c.execute('RELEASE posting_identity')


async def refresh(store, client, known=None, *, limit=200, urls=None, force=False):
    if not 1 <= limit <= 1000:
        raise ValueError('Public identity limit must be 1..1000')
    if force and not urls:
        raise ValueError('Force requires explicit posting URLs')
    now = time.time()
    with store.connect() as c:
        if known is None:
            from .posting_candidates import posting_urls
            known = posting_urls(c)
        checks = {r['url']: dict(r) for r in c.execute('SELECT * FROM public_posting_checks')}
        bound = dict(c.execute('SELECT raw_key,canonical_key FROM official_posting_aliases'))
        workday = phenom_identity.requisitions(c)
    selected_urls = set(urls) if urls is not None else None
    candidates, paired, variants = posting_candidates.candidates(known, bound, selected_urls, workday=workday)
    targets, details = {}, {}
    def add(request, seen, priority=False):
        group = targets.setdefault(request['url'], dict(request=request, raw_keys=set(), first_seen=seen, priority=False))
        group['raw_keys'].add(request['raw_key'])
        group['first_seen'] = min(group['first_seen'], seen)
        group['priority'] |= priority
    for request in candidates:
        add(request, now, True)
    for url, seen in known.items():
        if selected_urls is not None and url not in selected_urls:
            continue
        if 'gh_jid=' in url and (detail := greenhouse_identity.detail_source(url)):
            raw = detail['raw_key']
            if greenhouse_identity.official(bound.get(raw)):
                add(dict(detail, canonical_key=bound[raw]), seen, True)
            else:
                details.setdefault(raw, {})[detail['url']] = detail
        request = target(url, paired_icims=url in paired)
        if request:
            add(request, seen, url in paired)
    due = [value for url, value in targets.items() if force or url not in checks or
           (checks[url]['result'] == 'verified' and value['request']['kind'] not in ('dover', 'posting_redirect')
            and not value['raw_keys'] <= bound.keys()) or
           now - checks[url]['checked_at'] >= (7 * 86400 if checks[url]['result'] == 'verified' else 6 * 3600)]
    due.sort(key=lambda g: (g['request']['url'] in checks, not g['priority'],
                           checks[g['request']['url']]['checked_at'] if g['request']['url'] in checks else -g['first_seen'],
                           g['request']['url']))
    semaphore = asyncio.Semaphore(4)
    icims = {}
    async def fetch_icims(request):
        async with asyncio.timeout(15):
            return await fetch(client, request)

    async def icims_fetch(request):
        if request['url'] not in icims:
            icims[request['url']] = asyncio.create_task(fetch_icims(request))
        # A branded page timing out cannot cancel another page's shared read.
        return await asyncio.shield(icims[request['url']])

    async def read(group):
        async with semaphore:
            try:
                async with asyncio.timeout(25):
                    req = group['request']
                    evidence = await icims_fetch(req) if req['kind'] == 'icims' else await fetch(client, req, icims_fetch=icims_fetch)
                    return group, evidence
            except (TimeoutError, httpx.HTTPError, ValueError, TypeError, AttributeError, OSError, RecursionError):
                return group, None
    try:
        results = await asyncio.gather(*(read(g) for g in due[:limit]))
        # Spend only spare capacity on detail redirects for newly verified
        # boards. Otherwise the ordinary cache schedules them next time.
        if details and len(due) < limit:
            start = len(due)
            for group, proof in results:
                if not proof or not greenhouse_identity.official(proof['canonical_key']):
                    continue
                for key in proof.get('raw_keys', ()):
                    for detail in details.pop(key, {}).values():
                        request = dict(detail, canonical_key=proof['canonical_key'])
                        due.append(dict(request=request, raw_keys={key}))
            results.extend(await asyncio.gather(*(read(g) for g in due[start:limit])))
    finally:
        for task in icims.values():
            if not task.done():
                task.cancel()
        await asyncio.gather(*icims.values(), return_exceptions=True)
    verified = conflicts = guarded = 0
    with store.connect(True) as c:
        changed = set()
        local_conflicts = 0
        # Preserve an existing root even if the previously observed variant
        # that first established it has since disappeared from the feed.
        roots = set(bound.values())
        for entries in variants:
            try:
                evidence = posting_candidates.variant_evidence(entries, bound, roots, now)
                register_group(c, evidence, evidence['raw_keys'])
                changed.add(evidence['canonical_key'])
            except ValueError:
                local_conflicts += 1
        for group, evidence in results:
            error = None
            endpoint = group['request']['url']
            previous = c.execute('SELECT checked_at,result FROM public_posting_checks WHERE url=?', (endpoint,)).fetchone()
            if previous and previous['checked_at'] > now:
                continue
            if group['request']['kind'] == 'greenhouse_detail':
                c.execute('DELETE FROM greenhouse_detail_guards WHERE short_url=?', (endpoint,))
            if evidence:
                try:
                    if group['request']['kind'] == 'greenhouse_detail':
                        # A rejected or concurrent board binding cannot vouch for its redirect.
                        if not c.execute('SELECT 1 FROM official_posting_aliases WHERE raw_key=? AND canonical_key=?',
                                         (group['request']['raw_key'], evidence['canonical_key'])).fetchone():
                            raise ValueError('posting_identity_changed')
                        if guard := evidence.get('guard'):
                            guarded += 1
                            c.execute('INSERT INTO greenhouse_detail_guards VALUES(?,?,?,?,?,?)',
                                      (endpoint, group['request']['raw_key'], evidence['canonical_key'],
                                       guard, evidence['response_sha256'], now))
                            # Still unavailable for merging. Retry on the failure schedule.
                            c.execute('INSERT OR REPLACE INTO public_posting_checks VALUES(?,?,?)',
                                      (endpoint, now, 'guarded'))
                            continue
                    if evidence.get('workday_key') and not c.execute(
                            'SELECT 1 FROM workday_postings WHERE raw_key=? AND canonical_key=?',
                            (evidence['workday_key'], evidence['canonical_key'])).fetchone():
                        raise ValueError('unverified_workday_link')
                    keys = evidence.get('raw_keys', group['raw_keys'])
                    if linked := evidence.get('linked_key'):
                        keys = keys | {linked}
                    register_group(c, evidence, keys)
                    changed.add(evidence['canonical_key'])
                    verified += 1
                except ValueError:
                    error = 'identity_conflict'
                    conflicts += 1
            elif group['request']['kind'] == 'dover' and previous and previous['result'] == 'identity_conflict':
                # An outage is not new evidence that settles a disputed employer.
                error = 'identity_conflict'
            c.execute('INSERT OR REPLACE INTO public_posting_checks VALUES(?,?,?)',
                      (endpoint, now, error or ('verified' if evidence else 'unavailable')))
        from .application_links import reconcile_postings
        roots = {r[0] for r in c.execute('SELECT DISTINCT canonical_key FROM official_posting_aliases')}
        keys = changed | {key for key in roots
                if dover_identity.official(key) or greenhouse_identity.official(key)
                or workable_identity.official(key) or pinpoint_identity.official(key)
                or json.loads(key)[:3] in (
                    ['jobs.apple.com', 'apple', '@official'], ['icims.com', 'icims', '@official'],
                    ['jobs.jobvite.com', 'jobvite', '@official'])}
        merged = reconcile_postings(c, keys)
    return dict(checked=len(results), verified=verified, unavailable=len(results)-verified-conflicts,
                conflicts=conflicts, remaining=max(0, len(due)-limit),
                variants=len(variants)-local_conflicts, variant_conflicts=local_conflicts,
                **({'guarded': guarded} if guarded else {}),
                merged=merged['mergeable'], held=merged['held'])
