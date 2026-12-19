"""Audited, reversible consolidation of source aliases; never merge by title.

Old job/application/audit rows remain intact. Only discovery observations move;
job_aliases records the redirect and removes archived aliases from counts.
Every changed source/index row is journaled in the same transaction. This does
not copy unrelated Profiles, attachments or diagnostics for each small merge.
"""
import json
import time

from .job_match import job_index, posting_key


def migrate_verified_sources(c):
    """Repair already bound source rows once; normal reconciliation keeps up."""
    migration = 'verified-posting-source-reconciliation-v1'
    if c.execute('SELECT 1 FROM schema_migrations WHERE name=?', (migration,)).fetchone():
        return
    report = consolidate(c, False)
    c.execute('INSERT INTO schema_migrations VALUES(?,?,?)', (migration, time.time(), json.dumps(report)))


def preferred_job(c, ids):
    # Reuse existing processed records before untouched ones on new ingestion.
    rank = {'submitted': 0, 'submitted_unconfirmed': 1, 'needs_input': 2,
            'in_progress': 3, 'skipped': 4, 'retryable_failure': 5, 'not_started': 6}
    rows = [c.execute('SELECT j.id,j.first_seen,a.status,a.record,a.attempted_at,a.confirmed_at FROM jobs j JOIN applications a ON a.job_id=j.id WHERE j.id=?', (jid,)).fetchone() for jid in ids]
    # Choose the discovery representative; independent application rows and
    # their timelines are retained under their original IDs, never combined.
    return min(rows, key=lambda r: (not bool(r['record']), r['confirmed_at'] is None,
        r['attempted_at'] is None, rank.get(r['status'], 9), r['first_seen'], r['id']))['id']


def consolidate(c, dry_run=True, *, keys=None, index=None):
    # A caller that already built the job index in this transaction passes it;
    # only jobs rows define it, so record reattachment does not invalidate it.
    now = time.time()
    groups = []
    for key, ids in (job_index(c) if index is None else index).items():
        if keys is not None and key not in keys: continue
        if len(ids) < 2: continue
        ids = sorted(ids)
        canonical = preferred_job(c, ids)
        marks = ','.join('?' for _ in ids)
        reason = None
        apps = [dict(r) for r in c.execute(f'SELECT * FROM applications WHERE job_id IN ({marks})', ids)]
        owner = next(r for r in apps if r['job_id'] == canonical)
        processed = owner['status'] != 'not_started' or owner['version'] > 0 or bool(owner['record'])
        identities = {r['application_id'] for r in apps if r['application_id']}
        # A shared discovery job can have multiple historical submissions.
        # Preserve each complete inventory record and timeline independently.
        independent = len(identities) > 1 and all(
            r['application_id'] and r['record'] and r['status'] in {'submitted', 'submitted_unconfirmed'}
            for r in apps if r['application_id'] or r['record'] or r['status'] != 'not_started'
                or r['attempted_at'] is not None or r['confirmed_at'] is not None)
        states = {r['status'] for r in apps}
        # Untouched duplicates inherit the existing outcome, including a held
        # outcome. Conflicting processed states or an explicit reset stay held.
        if not independent and len(states - {'not_started'}) > 1: reason = 'application_state_conflict'
        if len(states)>1 and any(r['status']=='not_started' and r['version']>0 for r in apps): reason = 'owner_reset_conflict'
        # The owner's undo restores the canonical application only.
        # An untouched source may join it meanwhile, so a submitted posting is
        # not listed again as new; the canonical's screening is left as is.
        undo = {r[0] for r in c.execute(f'SELECT job_id FROM owner_submission_undo WHERE job_id IN ({marks}) AND expires>?', [*ids, now])}
        if undo - {canonical}: reason = 'active_submission_undo'
        removals = c.execute(f"""SELECT q.*,(SELECT actor FROM audit WHERE job_id=q.job_id AND event='screening'
            AND json_extract(payload,'$[1]')=q.kind ORDER BY id DESC LIMIT 1) actor
            FROM job_screening q WHERE job_id IN ({marks}) AND state='trash' AND expires_at>?""", [*ids, now]).fetchall()
        # Automatic exclusions carry no owner undo snapshot. Preserve the chosen
        # review and its restore deadline on the canonical row below. Explicit
        # owner removals and unknown provenance still retain their existing hold.
        automatic = {'sync-title-rule', 'sync-degree-rule', 'sync-location-rule',
                     'sync-sponsorship-rule', 'posting-sponsorship-rule', 'gpt-6-luna'}
        if any(r['actor'] not in automatic or r['reason']=='manual' or r['manual_keep'] for r in removals):
            reason = 'active_removal_undo'
        # An old job ID must not connect two different requisitions transitively.
        source_keys = {posting_key(r[0], c) for r in c.execute(f"SELECT json_extract(payload,'$.apply_url') FROM observations WHERE job_id IN ({marks})", ids)}
        if source_keys != {key}: reason = 'conflicting_source_identities'
        reviews = [dict(r) for r in c.execute(f'SELECT * FROM job_screening WHERE job_id IN ({marks})', ids)]
        from .application_progress import job_progress
        progress = [p for jid in ids if (p:=job_progress(c,jid))]
        if not independent and len({(r['stage'], r['message_id']) for r in progress}) > 1: reason = 'recruiting_progress_conflict'
        if len(identities) > 1 and not independent:
            reason = 'application_identity_conflict'
        group = {'canonical_id': canonical, 'aliases': [i for i in ids if i != canonical], 'reason': reason}
        groups.append(group)
        if dry_run or reason: continue
        # A compact before-image is enough to reverse this source-only change.
        # Applications and events are never mutated. Keep journals atomically
        # with the merge instead of making a full database copy on every tick.
        before = {
            table: [dict(r) for r in c.execute(f'SELECT {columns} FROM {table} WHERE job_id IN ({marks})', ids)]
            for table, columns in (
                ('observations', 'stream,source_id,job_id'),
                ('search_index', 'stream,source_id,job_id'),
                ('job_screening', '*'))}
        before['job_aliases'] = [dict(r) for r in c.execute(
            f'SELECT * FROM job_aliases WHERE canonical_id IN ({marks}) OR alias_id IN ({marks})', [*ids, *ids])]
        before['first_seen'] = c.execute('SELECT first_seen FROM jobs WHERE id=?', (canonical,)).fetchone()[0]
        # Keep all original evidence, fencing versions and audit IDs for inspection.
        for alias in group['aliases']:
            c.execute('INSERT INTO job_aliases VALUES(?,?,?)', (alias, canonical, now))
            # An already consolidated member may later acquire a new sibling
            # with the sole owner record. Keep every historical ID one hop away.
            c.execute('UPDATE job_aliases SET canonical_id=? WHERE canonical_id=?', (canonical, alias))
            c.execute('UPDATE observations SET job_id=? WHERE job_id=?', (canonical, alias))
            c.execute('UPDATE search_index SET job_id=? WHERE job_id=?', (canonical, alias))
        # Preserve explicit restores; otherwise a deleted alias stays suppressed.
        for kind in {r['kind'] for r in reviews}:
            # An untouched alias's automatic exclusion must not hide an
            # existing application. Keep its owner's screening state intact.
            if processed: continue
            options = [r for r in reviews if r['kind'] == kind]
            if undo and any(r['job_id'] == canonical for r in options): continue
            chosen = max(options, key=lambda r: (bool(r['manual_keep']), r['state'] == 'trash', r['reviewed_at']))
            version = max(r['version'] for r in options) + 1
            c.execute('INSERT OR REPLACE INTO job_screening VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                      (canonical, kind, chosen['state'], chosen['reason'], chosen['detail'], chosen['evidence'],
                       chosen['fingerprint'], chosen['reviewed_at'], chosen['expires_at'], version, chosen['manual_keep']))
        c.execute(f'UPDATE jobs SET first_seen=(SELECT min(first_seen) FROM jobs WHERE id IN ({marks})) WHERE id=?', [*ids, canonical])
        c.execute("INSERT INTO audit(job_id,event,actor,created,payload) VALUES(?,'source_alias_consolidation','jobs-admin',?,?)",
                  (canonical, now, json.dumps({**group, 'before': before})))
    return {'groups': len(groups), 'mergeable': sum(not g['reason'] for g in groups),
            'held': sum(bool(g['reason']) for g in groups), 'dry_run': dry_run, 'details': groups}


def link_legacy_avature_keys(c):
    """Retain exact URL identities already used by the board and submit guards."""
    import hashlib
    import time
    from urllib.parse import urlunsplit
    from .job_match import job_key
    migration = 'mantech-avature-urls-v1'
    if c.execute('SELECT 1 FROM schema_migrations WHERE name=?',(migration,)).fetchone():
        return
    prefix = '["careers.mantech.com","exact",%'
    keys = c.execute('SELECT job_key FROM jobs WHERE job_key LIKE ? UNION SELECT job_key FROM applications WHERE job_key LIKE ?', (prefix,prefix)).fetchall()
    changed = set()
    for raw, in keys:
        parts = json.loads(raw)
        if len(parts) != 5: continue
        host, _, path, query, fragment = parts
        url = urlunsplit(('https', host, path, query, fragment))
        key = job_key(url)
        if not key or json.loads(key)[1] != 'avature': continue
        digest = hashlib.sha256((raw + key).encode()).hexdigest()
        c.execute('INSERT OR IGNORE INTO official_posting_aliases VALUES(?,?,?,?,?)',(raw,key,url,digest,time.time()))
        changed.add(key)
    if changed:
        consolidate(c,False,keys=changed)
    c.execute('INSERT INTO schema_migrations VALUES(?,?,?)',(migration,time.time(),json.dumps({'postings':len(changed)})))
