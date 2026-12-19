"""Link outside receipts and verified posting variants without creating a new submission."""
from .application_state import matching_applications
from .job_duplicates import consolidate
from .job_match import job_index
from .verified_postings import canonical_key, canonical_map
from .greenhouse_identity import official as official_greenhouse


def reconcile_postings(c, keys):
    """Move sources, then attach eligible outside receipts to unique owners."""
    mapping = canonical_map(c) if keys else {}
    index = job_index(c, keys=keys, mapping=mapping)
    report = consolidate(c, False, index=index)
    archived = {alias for row in report['details'] if not row['reason'] for alias in row['aliases']}
    unique = {key: current for key, ids in index.items() if len(current := ids - archived) == 1}
    if unique:
        reconcile(c, index=unique, mapping=mapping)
    return report


def reconcile(c,job_ids=None,*,index=None,mapping=None):
    """Attach records and reuse their outcome across verified source identities."""
    changed=0
    # Reattaching changes the link only, so one index of jobs serves every
    # record; rebuilding it per record held the collector's write lock for minutes.
    if index is None: index=job_index(c)
    selected = set(job_ids) if job_ids is not None else None
    for external in c.execute("""SELECT job_id,job_key FROM applications
            WHERE job_id GLOB 'external:*' OR job_id GLOB 'historical:*'""").fetchall():
        key = canonical_key(external['job_key'], c, mapping=mapping)
        ids=set(index.get(key,()))
        if len(ids)!=1 or (selected is not None and ids.isdisjoint(selected)): continue
        if not official_greenhouse(key) and len({r['application_id'] for r in matching_applications(c, key) if r['application_id']}) > 1:
            continue
        jid=next(iter(ids));target=c.execute('SELECT * FROM applications WHERE job_id=?',(jid,)).fetchone()
        if not target or target['record'] or target['status']!='not_started' or target['version']>0:continue
        if official_greenhouse(key):
            # Attach the strongest existing record to an untouched listing.
            # Leave other application IDs, attempts and timelines independent.
            records = [r for r in matching_applications(c, key) if r['record'] and r['application_id'] and not r['deleted']]
            primary = min(records, key=lambda r: (r['confirmed_at'] is None, r['attempted_at'] is None,
                r['attempted_at'] or r['confirmed_at'] or r['updated'], r['application_id']), default=None)
            if primary is None or primary['job_id'] != external['job_id']: continue
        if c.execute('SELECT entry_id FROM application_links WHERE job_id=?',(jid,)).fetchone()[0] is not None:
            continue
        c.execute('DELETE FROM application_links WHERE job_id=?',(jid,))
        c.execute('UPDATE application_links SET job_id=?,job_key=? WHERE job_id=?',(jid,key,external['job_id']))
        c.execute('UPDATE owner_submission_undo SET job_id=? WHERE job_id=?',(jid,external['job_id']))
        changed+=1
    # A newly verified source can join a posting whose record already belongs
    # to another job row. Moving discovery sources to that owner preserves its
    # receipt/timeline instead of manufacturing another submission. The shared
    # consolidator retains explicit resets, conflicting records and undo holds.
    keys = {key for key, ids in index.items() if selected is None or ids & selected}
    consolidate(c, False, keys=keys, index=index)
    return changed
