"""The extension's ATS matching rules, with mandatory host/company scope.

job_match_rules.json is also bundled into the extension. Database job IDs stay
unchanged: this key is only for connecting application records to source URLs.
"""
import json
import re
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit, parse_qs, parse_qsl, urlencode, quote, unquote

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


RULES = json.loads(Path(__file__).with_name('job_match_rules.json').read_text())
# Marketing/referral parameters never identify a posting. Everything else in an
# unrecognised URL's query is kept, because some sites identify jobs only there.
TRACKING = re.compile(r'^(?:utm_.*|gh_src|gclid|fbclid|msclkid|mc_[ce]id|_ga|lever-(?:source|origin).*|ref|refid|referrer|source|src|trk)$', re.I)


def normalized_host(host):
    host = host.lower()
    if host.startswith('www.'): host = host[4:]
    if host == 'comeet.co': return 'comeet.com'
    return 'job-boards.greenhouse.io' if host == 'boards.greenhouse.io' else host


@lru_cache(maxsize=2048)
def _host_rules(host):
    """Cache public hosts only, never page URLs, queries or application data."""
    return tuple(rule for rule in RULES if re.search(rule['host'], host))


def job_key(url, *, preserve_workday_case=False):
    try:
        p = urlsplit(url)
        if p.scheme not in {'http','https'} or not p.hostname or p.username or p.password:
            return None
        host = normalized_host(p.hostname)
        query = parse_qs(p.query)
        for rule in _host_rules(host):
            if 'path' in rule and not re.search(rule['path'],p.path,re.I): continue
            parts = []
            if rule['name'] == 'greenhouse':
                if '/embed' in p.path:
                    parts = [query.get('for',[''])[0],query.get('token',[''])[0]]
                    # Some public feeds link to the embed endpoint without a
                    # company. Preserve that posting, but never invent a tenant
                    # or merge it with a scoped posting on the number alone.
                    if not parts[0] and parts[1] and re.fullmatch(r'/embed/job_app/?', p.path):
                        return json.dumps([host,'greenhouse_embed',parts[1]],separators=(',',':'),ensure_ascii=False)
                else:
                    m = re.search(r'^/([^/]+)/jobs/([^/]+)',p.path)
                    parts = list(m.groups()) if m else []
            elif 'query' in rule:
                parts = [next((query[k][0] for k in keys if query.get(k)), '') for keys in rule['query']]
            if (not parts or not all(parts)) and 'pattern' in rule:
                m = re.search(rule['pattern'],p.path)
                parts = list(m.groups()) if m else []
            if 'partPattern' in rule and any(not re.fullmatch(rule['partPattern'], part) for part in parts): continue
            if parts and all(parts):
                if rule['name'] == 'workday':
                    if SHARED_HOST.fullmatch(host):
                        scope = SHARED_SITE.match(p.path)
                        if not scope:
                            return None
                        parts.insert(0, scope[1])
                    if not preserve_workday_case:
                        return requisition_key([host, 'workday', *parts])
                if rule.get('lowercaseParts'):
                    parts = [part.lower() for part in parts]
                return json.dumps([host,rule['name'],*parts],separators=(',',':'),ensure_ascii=False)
            # A generic identifier rule (for example gh_jid on any careers site)
            # does not own its host: without the identifier, keep looking.
            if not rule.get('fallthrough'): return None
        pairs = sorted((k,v) for k,v in parse_qsl(p.query,keep_blank_values=True) if not TRACKING.match(k))
        return json.dumps([host,'exact',p.path.rstrip('/') or '/',urlencode(pairs),p.fragment],separators=(',',':'),ensure_ascii=False)
    except (ValueError,TypeError):
        return None


def workday_endpoint(url):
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
        raw = job_key(url)
        if not raw:
            return None
        cxs = f'https://{host}/wday/cxs/{tenant}/{site}/job/' + '/'.join(quote(part, safe='-_,') for part in decoded)
        return dict(raw_key=raw, tenant_host=official_host, tenant=tenant,
                    url=f'https://{host}{public_path}' + '/'.join(path), cxs_url=cxs)
    except (TypeError, ValueError):
        return None


def workday_official_key(target, req):
    return json.dumps([target['tenant_host'], 'workday', '@official', target['tenant'], req], separators=(',', ':'))
