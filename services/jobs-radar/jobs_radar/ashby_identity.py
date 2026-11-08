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

from .job_match import job_key

HOST = 'jobs.ashbyhq.com'
POSTING = re.compile(r'/[^/]+/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})')


def posting_id(raw):
    try:
        host, kind, path = json.loads(raw)
    except (TypeError, ValueError):
        return None
    match = host == HOST and kind == 'path' and POSTING.fullmatch(path)
    return match[1] if match else None


def _stored(c, posting):
    """Stored keys of this posting: listed jobs and recorded aliases."""
    pattern = json.dumps([HOST, 'path', '/%/' + posting], separators=(',', ':'))
    rows = c.execute('''SELECT job_key,first_seen FROM jobs WHERE job_key LIKE ?
        AND id NOT IN (SELECT alias_id FROM job_aliases)''', (pattern,)).fetchall()
    rows += [(r[0], None) for r in c.execute(
        'SELECT raw_key FROM official_posting_aliases WHERE raw_key LIKE ?', (pattern,))]
    return [(key, seen) for key, seen in rows if posting_id(key) == posting]


def plan(c, raw):
    """(canonical, variants to alias) for this posting, read-only; None when
    there is nothing to link or the variants belong to different identities."""
    from .verified_postings import canonical_key, equivalent_keys
    posting = posting_id(raw)
    if not posting:
        return None
    stored = _stored(c, posting)
    keys = {raw, *(key for key, _ in stored)}
    if len(keys) < 2:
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
        canonical = listed[0][1] if listed else None
        if canonical is None:
            return None
    pending = [key for key in sorted(keys) if key != canonical and canonical_key(key, c) != canonical]
    # Never reassign an identity group or form a chain through a variant.
    if any(equivalent_keys(key, c) != (key,) for key in pending):
        return None
    return canonical, pending


def link(c, url=None, *, raw=None):
    """Alias this posting's other path variants to one identity. Returns the
    canonical key when they agree, otherwise None (all stay separate)."""
    from .job_duplicates import consolidate
    result = plan(c, raw or job_key(url))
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
    if consolidate(c, False, keys={canonical})['held']:
        c.execute('ROLLBACK TO ashby_posting_alias')
        c.execute('RELEASE ashby_posting_alias')
        return None
    c.execute('RELEASE ashby_posting_alias')
    return canonical


def link_rows(c, rows):
    for row in rows:
        url = row.get('apply_url')
        if isinstance(url, str) and posting_id(job_key(url)):
            link(c, url)


def initialize(c):
    """Reconcile variants listed before this rule; later ones link on arrival."""
    pattern = json.dumps([HOST, 'path', '%'], separators=(',', ':'))
    seen = set()
    for (key,) in c.execute('SELECT job_key FROM jobs WHERE job_key LIKE ?', (pattern,)).fetchall():
        posting = posting_id(key)
        if posting and posting not in seen:
            seen.add(posting)
            link(c, raw=key)
