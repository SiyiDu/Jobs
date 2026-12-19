"""Reviewed official posting identities; never infer aliases from URL suffixes.

Bindings require official API evidence or a validated sole-posting embedding
observed by the extension background / explicitly corrected by the owner.
Collectors and URL hints cannot establish a new binding. Single-UID source
variants reuse only an already verified embedding in the same URL namespace.
"""
import json

from .oracle_identity import canonical as oracle_key
from .posting_evidence import VERIFIED_POSTINGS


def _workday_key(host, requisition):
    return json.dumps([host, 'workday', requisition], separators=(',', ':'))


# Exact existing URL keys, including their host/tenant, bound to the official
# requisition. The canonical key stays stable regardless of ingestion order.
_CANONICAL = {
    _workday_key(evidence['host'], posting['url_requisition']):
        _workday_key(evidence['host'], evidence['jobReqId'])
    for evidence in VERIFIED_POSTINGS for posting in evidence['postings']
}


def _has_dynamic(c):
    # Read-only migration/recovery audits also inspect databases predating this
    # optional registry. Do not initialize or mutate those inputs while reading.
    return c is not None and c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workday_postings'").fetchone() is not None


def canonical_key(key, c=None, *, mapping=None):
    from .comeet_identity import legacy_key, source_bindings, source_parts, source_variant
    if not key:
        return key
    if mapping is not None and key in mapping:
        return mapping[key]
    if mapping is None and c is not None and c.execute("SELECT 1 FROM sqlite_master WHERE name='official_posting_aliases'").fetchone():
        row = c.execute('SELECT canonical_key FROM official_posting_aliases WHERE raw_key=?', (key,)).fetchone()
        if row:
            return row[0]
    if target := oracle_key(key):
        return target
    # Only a single-uid source can use a verified Comeet embedding. Never
    # enumerate the registry while checking unrelated fields or postings.
    parts = source_parts(key) if '","exact",' in key else None
    original = source_variant(key, source_bindings(c)) if parts and len(parts[1]) == 1 else key
    if key.startswith(('["comeet.co",', '["comeet.com",')):
        original = legacy_key(original)
    original = _CANONICAL.get(key, original)
    if mapping is None and '","workday",' in key and _has_dynamic(c):
        row = c.execute('SELECT canonical_key FROM workday_postings WHERE raw_key IN (?,?) ORDER BY raw_key=? DESC LIMIT 1',
                        (key, original, key)).fetchone()
        if row:
            return row[0]
        # A reviewed legacy group may have been fetched via its other entry.
        members = [old for old, new in _CANONICAL.items() if new == original]
        if members:
            marks = ','.join('?' for _ in members)
            rows = {r[0] for r in c.execute(f'SELECT canonical_key FROM workday_postings WHERE raw_key IN ({marks})', members)}
            if len(rows) == 1:
                return next(iter(rows))
    return original


def canonical_map(c):
    """One snapshot for a whole job index, avoiding a query for every row."""
    dynamic = dict(c.execute('SELECT raw_key,canonical_key FROM workday_postings')) if _has_dynamic(c) else {}
    from .comeet_identity import legacy_map
    result = {**_CANONICAL, **legacy_map(c), **dynamic}
    if c.execute("SELECT 1 FROM sqlite_master WHERE name='official_posting_aliases'").fetchone():
        # Source variants are recorded here when collected or resolved, so the
        # index never re-derives them from every stored key and observation.
        result.update(dict(c.execute('SELECT raw_key,canonical_key FROM official_posting_aliases')))
    for old, root in _CANONICAL.items():
        official = {dynamic[member] for member, canonical in _CANONICAL.items()
                    if canonical == root and member in dynamic}
        if len(official) == 1:
            result[old] = next(iter(official))
    return result


def equivalent_keys(key, c=None):
    """Include pre-binding persisted keys without rewriting historical rows."""
    canonical = canonical_key(key, c)
    if not canonical:
        return ()
    keys = {key, canonical}
    workday = '","workday",' in canonical
    if workday:
        keys.update(old for old in _CANONICAL if canonical_key(old, c) == canonical)
    if canonical.startswith('["comeet.com","comeet",'):
        from .comeet_identity import legacy_map
        keys.update(old for old, target in legacy_map(c).items() if target == canonical)
    if c is not None and c.execute("SELECT 1 FROM sqlite_master WHERE name='official_posting_aliases'").fetchone():
        keys.update(r[0] for r in c.execute('SELECT raw_key FROM official_posting_aliases WHERE canonical_key=?', (canonical,)))
    if workday and _has_dynamic(c):
        keys.update(r[0] for r in c.execute('SELECT raw_key FROM workday_postings WHERE canonical_key=?', (canonical,)))
    return tuple(sorted(keys))
