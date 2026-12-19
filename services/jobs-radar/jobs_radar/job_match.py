"""Resolve URL keys against known postings and application evidence."""
import json
import re
from urllib.parse import urlsplit, parse_qsl

from .posting_keys import TRACKING, job_key, normalized_host, legacy_shared_key
from .verified_postings import canonical_key


def posting_key(url, c=None):
    """Server posting identity, including explicitly reviewed official aliases."""
    return canonical_key(job_key(url), c)


def job_index(c, *, mapping=None, keys=None):
    from .verified_postings import canonical_map
    if mapping is None:
        mapping = canonical_map(c)
    params = ()
    where = 'job_key IS NOT NULL'
    if keys is not None:
        # Ingestion only needs the incoming groups. Expand their historical
        # routes once, then seek those keys through jobs_job_key.
        wanted = set(keys) - {None}
        if not wanted:
            return {}
        routes = wanted | {raw for raw, root in mapping.items() if root in wanted}
        where = 'job_key IN (SELECT value FROM json_each(?))'
        params = (json.dumps(list(routes)),)
    index = {}
    for row in c.execute(f"SELECT id,job_key FROM jobs WHERE {where} AND id NOT IN (SELECT alias_id FROM job_aliases)", params):
        index.setdefault(mapping.get(row['job_key'], row['job_key']),set()).add(row['id'])
    return index


def posting_ids(c, key):
    """Look up one canonical group in the same transaction as its caller.

    The full index belongs to bulk jobs such as ingestion. A tab only needs
    the reviewed raw keys for *its* posting, including archived URL formats.
    """
    from .verified_postings import equivalent_keys
    if not key:
        return set()
    # Never lose the direct match (and its submission guard) to incomplete
    # alias metadata. identity_job_keys still validates the exported group.
    keys = tuple({key, *equivalent_keys(key, c)})
    marks = ','.join('?' for _ in keys)
    return {row[0] for row in c.execute(f'''SELECT id,job_key FROM jobs
        WHERE job_key IN ({marks}) AND NOT EXISTS (
            SELECT 1 FROM job_aliases a WHERE a.alias_id=jobs.id)''', keys)
        if canonical_key(row[1], c) == key}


def identity_job_keys(c, ids, url):
    """Read-only raw keys for one resolved, reviewed posting identity.

    Hints and arbitrary job_aliases rows do not create new URL equivalences.
    Refuse an invalid/oversized group rather than omit a submission guard key.
    """
    from .verified_postings import equivalent_keys
    marks = ','.join('?' for _ in ids)
    groups = {canonical_key(r[0], c) for r in c.execute(f'SELECT job_key FROM jobs WHERE id IN ({marks})', ids)}
    if len(groups) != 1 or None in groups:
        raise ValueError('Ambiguous posting identity key group')
    group = next(iter(groups))
    current = job_key(url)
    # A supported request-local hint can connect a careers hub and an ATS
    # without establishing a durable raw-key equivalence. Omit the optional
    # field for that hint rather than expand the reviewed group.
    if canonical_key(current, c) != group:
        return None
    values = equivalent_keys(current, c)
    if any(not isinstance(key, str) or not 1 <= len(key) <= 4096 for key in values):
        raise ValueError('Invalid posting identity key length')
    keys = sorted(set(values))
    if not 1 <= len(keys) <= 64 or current not in keys or any(canonical_key(key, c) != canonical_key(current, c) for key in keys):
        raise ValueError('Invalid posting identity key group')
    # Keep current-page validation working for the installed extension, which
    # still uses the old shared-host key. Never export that ambiguous key for
    # another URL or use it to associate server records.
    if json.loads(current)[1] == 'workday':
        original = job_key(url, preserve_workday_case=True)
        old_client = legacy_shared_key(original) or original
        keys = sorted(set(keys) | {old_client})
        if len(keys) > 64:
            raise ValueError('Invalid posting identity key group')
    return keys


def _tokens(url):
    p = urlsplit(url)
    # Requisition numbers (Workday REF088587W / JR100691-1, gh_jid, pid) and
    # UUIDs. Title slugs and years are shared by sibling postings, so no.
    ident = re.compile(r'[A-Za-z]{0,4}-?\d{5,}(?:-\d{1,3})?[A-Za-z]?|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', re.I)
    key = job_key(url)
    parts = json.loads(key) if key else None
    if parts and parts[1] != 'exact':
        # Known ATS identity outranks unrelated query values and nested URLs.
        text = '/'.join(parts[2:])
    else:
        # Unknown sites may identify postings by a scalar query ID, but a
        # returnUrl containing another posting is not this page's identity.
        query = '&'.join(value for key, value in parse_qsl(p.query, keep_blank_values=True)
                         if not TRACKING.match(key) and ident.fullmatch(value))
        text = p.path + '?' + query
    return {t.lower() for t in re.split(r'[^A-Za-z0-9-]+', text) if ident.fullmatch(t)}


def _scope(url):
    p = urlsplit(url)
    host = normalized_host(p.hostname or '')
    first = next((s for s in p.path.split('/') if s), '').lower()
    if host == 'jobs.smartrecruiters.com':
        oneclick = re.match(r'^/oneclick-ui/company/([^/]+)/(?:job|publication)/', p.path)
        if oneclick:
            first = oneclick[1].lower()
    # Multi-company ATS hosts are scoped by their company path segment.
    shared = {'job-boards.greenhouse.io','jobs.lever.co','jobs.eu.lever.co','jobs.ashbyhq.com',
              'jobs.smartrecruiters.com','apply.workable.com','app.careerpuck.com'}
    return (host, first if host in shared else '')


GENERIC = {'www', 'careers', 'career', 'jobs', 'job', 'apply', 'boards', 'jobboards', 'greenhouse', 'lever', 'ashbyhq',
           'myworkdayjobs', 'myworkdaysite', 'icims', 'smartrecruiters', 'workable', 'campus', 'external', 'global',
           'talent', 'recruiting', 'hire', 'com', 'io', 'co', 'net', 'org', 'ai', 'hr', 'us', 'app', 'en'}


def _brands(url):
    """Company names in a page's host and, on shared ATS hosts, its company path."""
    p = urlsplit(url)
    host = normalized_host(p.hostname or '')
    words = set(re.split(r'[.-]', host)) | {host.split('.')[0].replace('-', '')}
    if _scope(url)[1]:
        words.add(_scope(url)[1].replace('-', ''))
    return {w for w in words if len(w) >= 3 and w not in GENERIC and not re.fullmatch(r'wd\d+|fa|us\d*|\d+', w)}


def _corroborates(url, listed):
    """Same posting: its own site and a shared requisition number, or a company
    careers hub and its ATS (squarepoint-capital.com -> Greenhouse squarepointcapital,
    careers.amd.com -> campus-amd.icims.com) sharing the number and the company name."""
    page_key, listed_key = job_key(url), job_key(listed)
    if page_key and listed_key and page_key != listed_key:
        page_parts, listed_parts = json.loads(page_key), json.loads(listed_key)
        from .dover_identity import HOST, LEGACY
        # A request hint cannot substitute for a verified Dover employer.
        if {page_parts[0], listed_parts[0]} & {HOST, LEGACY}:
            return False
        if page_parts[:2] == listed_parts[:2] and page_parts[1] != 'exact':
            return False
    shared = _tokens(url) & _tokens(listed)
    if not shared:
        return False
    page_scope, listed_scope = _scope(url), _scope(listed)
    if page_scope == listed_scope:
        return True
    # Explicit tenant scopes on the same ATS host outrank fuzzy brand names:
    # Acme and AcmeLabs may reuse a requisition number but are distinct tenants.
    if page_scope[0] == listed_scope[0]:
        return False
    here, there = _brands(url), _brands(listed)
    return any(a == b or (len(a) >= 4 and len(b) >= 4 and (a in b or b in a)) for a in here for b in there)


def resolve(c, url, hint=None):
    """URL identity first. A website-launched job ID is accepted only when the
    current page repeats one of that job's requisition identifiers, on its own
    site or on the ATS behind the same company's careers hub (_corroborates).

    Returns (job_ids, method): method is 'url', 'hint' or None.
    """
    ids = posting_ids(c, posting_key(url, c))
    if ids: return sorted(ids), 'url'
    if not hint or not re.fullmatch(r'[a-f0-9]{24}', hint): return [], None
    alias = c.execute('SELECT canonical_id FROM job_aliases WHERE alias_id=?', (hint,)).fetchone() \
        if c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='job_aliases'").fetchone() else None
    target = alias[0] if alias else hint
    urls = [r[0] for r in c.execute("SELECT DISTINCT json_extract(payload,'$.apply_url') FROM observations WHERE job_id=?", (target,)) if r[0]]
    from .greenhouse_identity import official as official_greenhouse
    # A verified Greenhouse tenant is stronger than a request's brand hint.
    # Its other official entries would already have resolved above.
    if any(official_greenhouse(posting_key(u, c)) for u in urls):
        return [], None
    try:
        if not any(_corroborates(url, u) for u in urls): return [], None
    except ValueError:
        return [], None
    group = set()
    for key in {posting_key(u, c) for u in urls}:
        group.update(posting_ids(c, key))
    return sorted(group or {target}), 'hint'
