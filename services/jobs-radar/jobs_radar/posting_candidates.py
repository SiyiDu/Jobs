"""Batch candidate lookup. A number selects peers, never a merge by itself."""
from collections import defaultdict
import hashlib
import json
import re
from urllib.parse import parse_qsl, urljoin, urlsplit

from . import greenhouse_identity as gh, phenom_identity
from .posting_keys import job_key, TRACKING


GUID = r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
BOARD = re.compile(rf'/([a-z0-9]+)/jobboard/({GUID})/opportunitydetail', re.I)
JOB = re.compile(r'/(?:jobs?|position|search|JobDetail)/(?:[^/]+/)?([0-9]{4,20})(?:/detail)?/?$', re.I)


def jobvite(parts):
    if len(parts) == 3 and parts[:2] == ['jobs.jobvite.com', 'path']:
        return re.fullmatch(r'/([a-zA-Z0-9_-]{1,100})/job/([a-zA-Z0-9_-]{6,64})', parts[2])


def variant(parts):
    """A scoped, stable posting ID. Retain every tenant and board boundary."""
    host, kind = parts[:2]
    if kind == 'exact' and re.fullmatch(r'recruiting[0-9]*\.ultipro\.(?:com|ca)', host):
        _, _, path, query, fragment = parts
        board = BOARD.fullmatch(path)
        ident = re.fullmatch(rf'opportunityid=({GUID})', query, re.I)
        if board and ident and not fragment:
            return host, path.lower(), ident[1].lower()
    if kind == 'path' and re.fullmatch(r'[a-z0-9-]+\.applytojob\.com', host):
        if route := re.fullmatch(r'/apply/([A-Za-z0-9]{10})(?:/[\w-]+)?', parts[2]):
            return host, route[1]
    if kind == 'smartrecruiters' and len(parts) == 4 and re.fullmatch(r'[a-zA-Z0-9_-]+', parts[2]):
        return host, parts[2].lower(), parts[3]


def observed_urls(c):
    """Project URLs before grouping; SQLite GROUP BY spills whole feed payloads.

    Legacy observations contain long descriptions. Sorting those JSON values
    exhausts the collector's bounded /tmp even though the URL set is small.
    """
    result = {}
    for url, seen in c.execute("""SELECT json_extract(payload,'$.apply_url'),first_seen FROM observations
                                WHERE json_extract(payload,'$.apply_url') IS NOT NULL"""):
        if url:
            result[url] = min(seen, result.get(url, seen))
    return result


def posting_urls(c):
    """One inventory for discovery and application-first matching.

    Only public ATS targets can be constructed from a receipt. An untrusted
    link in a record must never turn into a new arbitrary network request.
    """
    from . import dover_identity as dover
    result = observed_urls(c)
    for raw, url, seen in c.execute("""SELECT job_key,json_extract(record,'$.jobLink'),updated
            FROM applications WHERE record IS NOT NULL AND coalesce(deleted,0)=0"""):
        # A record can be keyed by the ATS while its public link has already
        # changed to a branded site, or vice versa.
        linked = job_key(url)
        for key in {raw, linked} - {None}:
            try:
                parts = json.loads(key)
            except ValueError:
                continue
            if not isinstance(parts, list) or len(parts) < 3 or not all(isinstance(p, str) for p in parts):
                continue
            if scoped := gh.scoped(parts):
                result.setdefault(scoped, seen)
            elif site := jobvite(parts):
                result.setdefault('https://jobs.jobvite.com' + site[0], seen)
            elif len(parts) == 3 and parts[1] == 'icims' and parts[0].endswith('.icims.com') and parts[2].isdecimal():
                result.setdefault(f'https://{parts[0]}/jobs/{parts[2]}/job', seen)
            elif len(parts) == 3 and parts[1] in ('gh_jid', 'greenhouse_custom') and parts[2].isdecimal():
                public = url if key == linked and gh.https_page(url) else f'https://{parts[0]}/?gh_jid={parts[2]}'
                result.setdefault(public, seen)
        if not linked:
            continue
        host = urlsplit(url).hostname
        if (dover.route(url) or gh.unscoped(url) or variant(json.loads(linked))
                or host == 'jobs.apple.com' or host.endswith(('.myworkdayjobs.com', '.myworkdaysite.com'))):
            result.setdefault(url, seen)
    return result


def candidates(known, bound, selected=None, *, workday=None):
    """Bucket public routes once, without comparing every URL with every other.

    The first-party endpoint or exact provider-scoped ID is the proof. No
    company name, job title, location or approximate similarity is used.
    """
    hubs, scoped, custom, icims = defaultdict(set), defaultdict(dict), {}, set()
    branded, job_sites = defaultdict(set), defaultdict(dict)
    legacy, routes, issuers, variants = set(), defaultdict(set), {}, defaultdict(dict)
    requests = []
    for url in known:
        if not isinstance(url, str) or not url.startswith('https://') or len(url) > 4096:
            continue
        if not (raw := job_key(url)):
            continue
        parts = json.loads(raw)
        host, kind = parts[:2]
        if (kind == 'exact' and workday and '/job/' in parts[2]
                and (raw not in bound if selected is None else url in selected)
                and (board := phenom_identity.candidate(url, raw, workday))):
            requests.append(board)
        if kind in ('gh_jid', 'greenhouse_custom'):
            hubs[parts[-1]].add(raw)
            branded[parts[-1]].add(url)
        elif kind == 'greenhouse' and (endpoint := gh.scoped(parts)):
            scoped[parts[-1]][raw] = endpoint
        elif kind == 'greenhouse_embed' and gh.unscoped(url):
            legacy.add(parts[-1])
        elif kind == 'icims':
            icims.add(parts[-1])
        elif host == 'jobs.jobvite.com' and (site := jobvite(parts)):
            job_sites[site[2]][raw] = dict(kind='jobvite', raw_key=raw, number=site[2],
                                          site=site[1], url='https://jobs.jobvite.com' + site[0])
        elif token := variant(parts):
            # Do not retain attribution, referral or other query parameters.
            page = urlsplit(url)
            query = parts[3] if kind == 'exact' else ''
            variants[token][raw] = page._replace(query=query, fragment='').geturl()
        elif kind == 'exact' and re.fullmatch(r'/jobs/[0-9]+', parts[2]) and not parts[4]:
            if all(k == 'lang' or (k, v) == ('icims', '1') for k, v in parse_qsl(parts[3], keep_blank_values=True)):
                custom[url] = parts[2].split('/')[-1]
        elif kind == 'exact' or (len(parts) == 3 and parts[-1].isdecimal()):
            page = urlsplit(url)
            match = JOB.search(page.path)
            if (not match or page.fragment or page.netloc != page.hostname
                    or any(not TRACKING.fullmatch(k) for k, _ in parse_qsl(page.query, keep_blank_values=True))):
                continue
            number = match[1]
            routes[number].add(raw)
            # Only a provider recognized by the existing ATS rules can vouch
            # for a redirect. Never request the destination or an exact URL.
            if (kind != 'exact' and parts[-1] == number and page.hostname == host
                    and re.fullmatch(r'/[a-zA-Z0-9_/-]+', page.path)):
                issuers[raw] = (number, f'https://{host}{page.path}')

    allowed = {job_key(url) for url in selected if url in known} if selected is not None else None
    def relevant(keys):
        return (allowed is None or not allowed.isdisjoint(keys)) and len({bound.get(k, k) for k in keys}) > 1

    requests.extend(request for group in job_sites.values() if relevant(group.keys())
                    for request in group.values())
    for number in scoped.keys() & hubs.keys():
        claimed = {bound.get(key, key) for key in hubs[number]}
        selected_hub = allowed is None or not allowed.isdisjoint(hubs[number])
        for raw, endpoint in scoped[number].items():
            if number in legacy and urlsplit(endpoint).hostname == gh.HOST:
                continue
            if (selected_hub or raw in allowed) and claimed != {bound.get(raw, raw)}:
                requests.append(dict(kind='greenhouse_scoped', raw_key=raw, number=number,
                                     url=endpoint, peers=hubs[number], observed=branded[number]))
    ambiguous = {number for number, peers in routes.items() if relevant(peers)}
    for raw, (number, endpoint) in issuers.items():
        if number in ambiguous:
            requests.append(dict(kind='posting_redirect', raw_key=raw, number=number,
                                 url=endpoint, peers=routes[number]))
    paired = {url for url, number in custom.items() if number in icims}
    return requests, paired, [entries for entries in variants.values() if relevant(entries.keys())]


def redirected(request, status, location):
    page = gh.https_page(urljoin(request['url'], location or ''))
    if (page and all(TRACKING.fullmatch(k) for k, _ in parse_qsl(page.query, keep_blank_values=True))
            and (route := JOB.search(page.path)) and route[1] == request['number']):
        key = job_key(page.geturl())
        if key in request['peers'] and key != request['raw_key']:
            proof = json.dumps([status, request['url'], page.geturl()]).encode()
            return dict(raw_keys={request['raw_key']}, canonical_key=key, endpoint=request['url'],
                        response_sha256=hashlib.sha256(proof).hexdigest())
    raise ValueError('posting_redirect_identity')


def variant_evidence(entries, bound, existing, now):
    # Keep a previously verified root. Never bridge independent bindings.
    roots = {bound.get(key, key) for key in entries if key in bound or key in existing}
    if len(roots) > 1:
        raise ValueError('posting_identity_changed')
    canonical = next(iter(roots)) if roots else min(entries)
    digest = hashlib.sha256(json.dumps(sorted(entries)).encode()).hexdigest()
    return dict(raw_keys=set(entries) - {canonical}, canonical_key=canonical,
                endpoint=entries[min(entries)], response_sha256=digest, checked_at=now)
