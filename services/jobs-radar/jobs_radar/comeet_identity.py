"""Tenant-scoped Comeet identities and observed, listed embedding relationships.

Only the extension background's current sole-posting frame tree, or an explicit
owner correction, supplies an embedding. URL hints and titles never do so.
"""
import hashlib
import json
import time
from urllib.parse import parse_qs, parse_qsl, urlsplit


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


def migrate_source_variants(c):
    """Consolidate legacy untouched source variants, retaining existing audits."""
    migration = 'comeet-verified-source-variants-v1'
    if c.execute('SELECT 1 FROM schema_migrations WHERE name=?', (migration,)).fetchone():
        return
    from .job_duplicates import consolidate
    variants = source_variants(c)
    # Record legacy variants like newly encountered ones, so the job index
    # groups them from the alias table.
    for raw in variants:
        remember_source_key(c, raw)
    report = consolidate(c, False, keys=set(variants.values()))
    c.execute('INSERT INTO schema_migrations VALUES(?,?,?)', (migration, time.time(), json.dumps(report)))


def observe(c, url, source_url):
    """Unknown hubs stay external; an optional association must not lose a receipt."""
    from .posting_keys import job_key
    key = posting(url)
    if not key or not isinstance(source_url, str):
        return
    uids = {value.lower() for value in parse_qs(urlsplit(source_url).query).get('uid', [])}
    if json.loads(key)[3] not in uids or not c.execute(
        'SELECT 1 FROM jobs WHERE job_key=?', (job_key(source_url),)
    ).fetchone():
        return
    bind(c, url, source_url, evidence='extension_current_frame_tree')


def bind(c, url, source_url, *, evidence):
    from .posting_keys import job_key
    from .public_job_url import public_job_url
    key = posting(url)
    if not key or not isinstance(source_url, str):
        raise ValueError('Expected a scoped Comeet posting and its listed source')
    source_url = public_job_url(source_url)
    source_key = job_key(source_url)
    parts = json.loads(key)
    # The observed frame disambiguates multiple uid values; the URL alone does not.
    uids = {value.lower() for value in parse_qs(urlsplit(source_url).query).get('uid', [])}
    if parts[3] not in uids or posting(source_url):
        raise ValueError('Embedded posting does not corroborate the listed source')
    ids = {r[0] for r in c.execute('SELECT id FROM jobs WHERE job_key=?', (source_key,))}
    if not ids:
        raise ValueError('Embedding source is not a known posting')
    keys = {key, source_key}
    # Preserve persisted pre-fix keys, without changing IDs or inferring other hubs.
    keys.update(raw for raw, canonical in legacy_map(c).items() if canonical == key)
    for raw in keys:
        old = c.execute('SELECT canonical_key FROM official_posting_aliases WHERE raw_key=?', (raw,)).fetchone()
        if old and old[0] != key:
            raise ValueError('Posting identity conflicts with an existing binding')
    digest = hashlib.sha256(json.dumps([url, source_url, evidence]).encode()).hexdigest()
    for raw in keys:
        c.execute('''INSERT INTO official_posting_aliases VALUES(?,?,?,?,?)
            ON CONFLICT(raw_key) DO UPDATE SET checked_at=excluded.checked_at''',
            (raw, key, source_url, digest, time.time()))
    from .application_records import reconcile
    reconcile(c, ids)
    return ids
