"""Tenant-scoped Comeet identities and observed, listed embedding relationships.

Only the extension background's current sole-posting frame tree, or an explicit
owner correction, supplies an embedding. URL hints and titles never do so.
"""
import hashlib
import json
import time
from urllib.parse import parse_qsl


def posting(url):
    from .posting_keys import job_key
    key = job_key(url)
    parts = json.loads(key) if key else []
    return key if len(parts) == 4 and parts[:2] == ['comeet.com', 'comeet'] else None


def legacy_key(key):
    try:
        old = json.loads(key)
        if len(old) >= 3 and old[0] in {'comeet.co', 'comeet.com'} and old[1] in {'path', 'exact'}:
            return posting('https://' + old[0] + old[2]) or key
    except (ValueError, TypeError):
        pass
    return key


def legacy_map(c):
    if c is None:
        return {}
    # Binary key ranges use the posting indexes, unlike a leading wildcard.
    start = '["comeet.'
    return {raw: target for table in ('jobs', 'applications')
            for raw, in c.execute(f'SELECT job_key FROM {table} WHERE job_key BETWEEN ? AND ?',
                                  (start, start + '\uffff'))
            if (target := legacy_key(raw)) != raw}


def source_parts(raw):
    """Scope a source URL's uid without treating every query parameter as noise."""
    try:
        host, kind, path, query, fragment = json.loads(raw)
        if kind != 'exact':
            return None
        pairs = parse_qsl(query, keep_blank_values=True)
        uids = {value.lower() for name, value in pairs if name == 'uid' and value}
        if not uids:
            return None
        qualifiers = tuple(sorted((name, value) for name, value in pairs
                                  if value and name != 'uid' and not (name == 'page' and value.isdecimal())))
        slugs = frozenset(name for name, value in pairs if not value)
        return (host, path, fragment, qualifiers), uids, slugs
    except (ValueError, TypeError):
        return None


def source_bindings(c):
    """Only an already verified embedding establishes the site's uid namespace."""
    if c is None or not c.execute("SELECT 1 FROM sqlite_master WHERE name='official_posting_aliases'").fetchone():
        return []
    bindings = []
    start = '["comeet.com","comeet",'
    for row in c.execute('SELECT raw_key,canonical_key FROM official_posting_aliases WHERE canonical_key BETWEEN ? AND ?',
                         (start, start + '\uffff')):
        parts = source_parts(row[0])
        try:
            official = json.loads(row[1])
            if parts and len(official) == 4 and official[:2] == ['comeet.com', 'comeet'] and official[3] in parts[1]:
                bindings.append((parts, row[1], official[3]))
        except (ValueError, TypeError):
            continue
    return bindings


def source_variant(key, bindings):
    parts = source_parts(key)
    if not parts or len(parts[1]) != 1:
        return key
    scope, uids, slugs = parts
    candidates = {canonical for (known_scope, _, known_slugs), canonical, uid in bindings
                  if scope == known_scope and uid in uids and slugs <= known_slugs}
    return next(iter(candidates)) if len(candidates) == 1 else key


def source_variants(c, bindings=None):
    """Every stored variant, for the one-time consolidation migration only."""
    from .posting_keys import job_key
    bindings = source_bindings(c) if bindings is None else bindings
    if not bindings:
        return {}
    keys = {r[0] for r in c.execute('SELECT job_key FROM jobs')}
    # A new observation may already reuse a canonical job ID. Its raw source
    # still belongs in removal/submission identity checks.
    keys.update(job_key(r[0]) for r in c.execute(
        "SELECT DISTINCT json_extract(payload,'$.apply_url') FROM observations"))
    return {key: canonical for key in keys if key and (canonical := source_variant(key, bindings)) != key}


def remember_source_variant(c, url):
    """Retain encountered keys so a previous tab's submit guard stays related."""
    from .posting_keys import job_key
    remember_source_key(c, job_key(url))


def remember_source_key(c, raw):
    if not source_parts(raw) or c.execute('SELECT 1 FROM official_posting_aliases WHERE raw_key=?', (raw,)).fetchone():
        return
    canonical = source_variant(raw, source_bindings(c))
    if raw == canonical:
        return
    for row in c.execute('SELECT * FROM official_posting_aliases WHERE canonical_key=? ORDER BY raw_key', (canonical,)):
        parts = source_parts(row['raw_key'])
        if parts and source_variant(raw, [(parts, canonical, json.loads(canonical)[3])]) == canonical:
            digest = hashlib.sha256(json.dumps([raw, canonical, row['raw_key'], row['response_sha256']]).encode()).hexdigest()
            c.execute('INSERT INTO official_posting_aliases VALUES(?,?,?,?,?)',
                      (raw, canonical, row['endpoint'], digest, time.time()))
            return
