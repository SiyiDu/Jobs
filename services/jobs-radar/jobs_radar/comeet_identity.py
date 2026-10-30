"""Tenant-scoped Comeet identities and observed, listed embedding relationships.

Only the extension background's current sole-posting frame tree, or an explicit
owner correction, supplies an embedding. URL hints and titles never do so.
"""
import hashlib
import json
import time
from urllib.parse import parse_qs, urlsplit


def posting(url):
    from .job_match import job_key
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
    return {r[0]: legacy_key(r[0]) for r in c.execute(
        "SELECT job_key FROM jobs WHERE job_key LIKE '%comeet.%' UNION SELECT job_key FROM applications WHERE job_key LIKE '%comeet.%'"
    ) if legacy_key(r[0]) != r[0]}


def observe(c, url, source_url):
    """Unknown hubs stay external; an optional association must not lose a receipt."""
    from .job_match import job_key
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
    from .job_match import job_key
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
