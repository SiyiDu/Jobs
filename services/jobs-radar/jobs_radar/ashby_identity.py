"""One Ashby posting under its company slug and its organization ID.

Ashby posting IDs are global UUIDs. The same posting is published as
jobs.ashbyhq.com/<company-slug>/<posting> and /<organization-id>/<posting>,
and Ashby itself moves a /<slug>/ page to the organization path within the
same document. Path variants of one posting ID are therefore one identity.
The identity already stored stays canonical; a later variant aliases to it.
"""
import hashlib
import json
import re
import time

from .job_match import job_key, posting_ids

HOST = 'jobs.ashbyhq.com'
UUID = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}')
POSTING = re.compile(rf'/([a-z0-9._-]+)/({UUID.pattern})')


def _posting_parts(raw):
    try:
        host, kind, path = json.loads(raw)
    except (TypeError, ValueError):
        return None
    match = host == HOST and kind == 'path' and isinstance(path, str) and POSTING.fullmatch(path)
    return match.groups() if match else None


def posting_id(raw):
    parts = _posting_parts(raw)
    return parts[1] if parts else None


def _pattern(posting):
    # LIKE alone cannot seek into our binary posting indexes. Limit the
    # search to this host before matching the slug or organization UUID.
    prefix = f'["{HOST}","path","/'
    return prefix, prefix + '\uffff', prefix + '%/' + posting + '"]'


def _stored(c, posting):
    """Stored keys of this posting: listed jobs and recorded aliases."""
    pattern = _pattern(posting)
    rows = c.execute('''SELECT job_key,first_seen FROM jobs WHERE job_key BETWEEN ? AND ? AND job_key LIKE ?
        AND id NOT IN (SELECT alias_id FROM job_aliases)''', pattern).fetchall()
    rows += [(r[0], None) for r in c.execute(
        'SELECT raw_key FROM official_posting_aliases WHERE raw_key BETWEEN ? AND ? AND raw_key LIKE ?', pattern)]
    return [(key, seen) for key, seen in rows if posting_id(key) == posting]


def _external_records(c, posting):
    return c.execute('''SELECT job_key FROM applications WHERE job_key BETWEEN ? AND ? AND job_key LIKE ?
        AND record IS NOT NULL AND (job_id GLOB 'external:*' OR job_id GLOB 'historical:*')''',
        _pattern(posting)).fetchall()


def plan(c, raw, *, incoming=()):
    """(canonical, variants to alias) for this posting, read-only; None when
    there is nothing to link or the variants belong to different identities."""
    from .verified_postings import canonical_key, equivalent_keys
    posting = posting_id(raw)
    if not posting:
        return None
    stored = _stored(c, posting)
    external_keys = {key for key, in _external_records(c, posting) if posting_id(key) == posting}
    keys = {raw, *incoming, *external_keys, *(key for key, _ in stored)}
    # Ashby changes the form's company slug to an organization ID. A second
    # slug or a second organization is no evidence that it owns the posting.
    if len(keys) != 2 or sum(bool(UUID.fullmatch(_posting_parts(key)[0])) for key in keys) != 1:
        return None
    # A variant already bound (to an earlier variant or a reviewed Lever
    # original) names the identity; otherwise the earliest listed job does.
    bound = {target for key in keys if (target := canonical_key(key, c)) != key}
    if len(bound) > 1:
        return None
    if bound:
        canonical = next(iter(bound))
    else:
        listed = sorted((seen, key) for key, seen in stored if seen is not None)
        canonical = listed[0][1] if listed else min(external_keys or keys)
    pending = [key for key in sorted(keys) if key != canonical and canonical_key(key, c) != canonical]
    # Never reassign an identity group or form a chain through a variant.
    if any(equivalent_keys(key, c) != (key,) for key in pending):
        return None
    if external_keys and pending:
        from .application_records import matching_applications
        identities = {r['application_id'] for key in keys for r in matching_applications(c, key) if r['application_id']}
        if len(identities) > 1:
            return None
    return canonical, pending


def link(c, url=None, *, raw=None, incoming=()):
    """Alias this posting's other path variants to one identity. Returns the
    canonical key when they agree, otherwise None (all stay separate)."""
    from .job_duplicates import consolidate
    result = plan(c, raw or job_key(url), incoming=incoming)
    if not result:
        return None
    canonical, pending = result
    if not pending:
        return canonical
    c.execute('SAVEPOINT ashby_posting_alias')
    now = time.time()
    for key in pending:
        digest = hashlib.sha256(json.dumps([key, canonical, 'ashby_posting_id']).encode()).hexdigest()
        c.execute('INSERT INTO official_posting_aliases VALUES(?,?,?,?,?)',
                  (key, canonical, 'https://' + HOST + json.loads(key)[2], digest, now))
    # History moves with the identity, or both stay separate as before.
    if consolidate(c, False, index={canonical: posting_ids(c, canonical)})['held']:
        c.execute('ROLLBACK TO ashby_posting_alias')
        c.execute('RELEASE ashby_posting_alias')
        return None
    c.execute('RELEASE ashby_posting_alias')
    return canonical


def link_rows(c, rows):
    by_posting = {}
    for row in rows:
        key = job_key(row.get('apply_url'))
        if posting := posting_id(key):
            by_posting.setdefault(posting, set()).add(key)
    for keys in by_posting.values():
        link(c, raw=min(keys), incoming=keys)


def initialize(c):
    """Reconcile variants listed before this rule; later ones link on arrival."""
    pattern = json.dumps([HOST, 'path', '%'], separators=(',', ':'))
    seen = set()
    for (key,) in c.execute('SELECT job_key FROM jobs WHERE job_key LIKE ?', (pattern,)).fetchall():
        posting = posting_id(key)
        if posting and posting not in seen:
            seen.add(posting)
            link(c, raw=key)
