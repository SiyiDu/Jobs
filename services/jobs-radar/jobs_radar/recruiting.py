"""Private, evidence-linked recruiting progress."""
import json
import time

from .application_kind import resolve
from .application_timeline import STAGES as PROGRESS_STAGES, progress_events, progress_summary, recorded_stage
STAGES = set(PROGRESS_STAGES) | {'received'}


class Recruiting:
    def __init__(self, store):
        self.store = store

    def overview(self):
        """Lifetime recorded applications, independent of discovery and display filters."""
        fields = ('submitted', 'waiting', 'assessment', 'phone_screen', 'screen', 'interview', 'offer',
                  'accepted', 'rejected', 'withdrawn', 'offer_declined', 'archived', 'unverified', 'ever_advanced', 'submission_unconfirmed')
        counts = {kind:dict.fromkeys(fields, 0) for kind in ('newgrad','internship','unknown')}
        highest_counts = {kind:dict.fromkeys(('no_answer','assessment','interview','offer'),0) for kind in counts}
        display_counts={kind:dict.fromkeys(('submitted','no_answer','assessment','interview','offer','accepted','rejected','withdrawn','offer_declined','archived'),0) for kind in counts}
        with self.store.connect(read_only=True) as c:
            c.execute('BEGIN')
            events=progress_events(c)
            # Count ledger entries, never mirrored listing statuses. Retain separate
            # applications after a listing merge, but omit old status-only aliases.
            for app in c.execute("""SELECT a.application_id,a.status,a.record,a.progress,a.deleted,l.job_id,
                    CASE WHEN coalesce(json_extract(a.record,'$.kind'),'unknown') NOT IN ('newgrad','internship')
                    THEN (SELECT json_group_array(DISTINCT json_extract(payload,'$.kind')) FROM observations
                          WHERE job_id=coalesce(j.canonical_id,l.job_id)) END AS kinds
                    FROM application_ledger a JOIN application_links l USING(entry_id)
                    LEFT JOIN job_aliases j ON j.alias_id=l.job_id
                    WHERE (a.record IS NOT NULL AND a.deleted=0) OR
                        (a.status IN ('submitted','submitted_unconfirmed') AND (j.alias_id IS NULL OR a.application_id IS NOT NULL))"""):
                kind=resolve(c,app['job_id'],json.loads(app['record'] or '{}'),observed_kinds=json.loads(app['kinds'] or '[]'))
                current=json.loads(app['progress']) if app['progress'] else None
                summary=progress_summary(current,events.get(app['application_id'],())) if current else {}
                if app['record'] and not app['deleted']:
                    highest_counts[kind][summary.get('highest_stage','no_answer')]+=1
                bucket=counts[kind]
                if app['status']=='submitted_unconfirmed':
                    bucket['submission_unconfirmed']+=1
                if app['status']!='submitted': continue
                bucket['submitted']+=1
                stage=recorded_stage(current)
                bucket['waiting' if stage=='received' else stage if stage in STAGES and stage!='applied' else 'unverified']+=1
                bucket['ever_advanced']+=summary.get('ever_advanced',False)
                display_counts[kind]['submitted']+=1
                display_counts[kind][summary.get('display_stage','no_answer')]+=1
        return {'counts':counts, 'total':{f:sum(v[f] for v in counts.values()) for f in fields},
                'display_counts':display_counts,
                'highest_stage_counts':highest_counts,
                'highest_stage_total':{stage:sum(v[stage] for v in highest_counts.values()) for stage in ('no_answer','assessment','interview','offer')},
                'as_of':time.time(),
                'scope':'All recorded canonical applications, including closed and historical jobs.',
                'waiting_definition':'Receipt confirmed, no later progress recorded. No matching email is unverified, never proof of no reply.',
                'advancement_definition':'Highest stage counts each recorded application once, including external and submission-unconfirmed records. OA requires screening evidence or an explicit owner decision to include it; completion alone is not advancement. Rejections retain historical advancement. Submission evidence counts remain separate.'}


def company_postings(c, company):
    """Include inactive source observations. A posting alone is never a personal record."""
    return dict(c.execute("""
        SELECT a.job_id, a.application_id
        FROM (SELECT DISTINCT job_id FROM observations
              WHERE instr(lower(json_extract(payload,'$.company')),lower(?))>0) hits
        JOIN applications a USING(job_id) WHERE a.deleted=0""", (company,)))


def add_posting_context(c, page):
    """Attach only this page's posting sources. Prefer application identity to posting identity."""
    if not page:
        return
    by_job = {item['job_id']: item for item in page}
    job_ids = json.dumps(list(by_job))
    # The posting version is distinct from the metadata and recruiting versions.
    for row in c.execute("""SELECT job_id, status, version FROM applications
            WHERE job_id IN (SELECT value FROM json_each(?))""", (job_ids,)):
        by_job[row['job_id']].update(application_status=row['status'], application_version=row['version'])
    sources = {}
    for item in page:
        item['sources'] = sources.setdefault(item['listing_id'], [])
    for row in c.execute("""SELECT job_id,payload FROM observations
            WHERE job_id IN (SELECT value FROM json_each(?))
            ORDER BY job_id, present DESC, last_seen DESC, stream, source_id""", (json.dumps(list(sources)),)):
        data = json.loads(row['payload'])
        sources[row['job_id']].append({k: data.get(k) for k in
            ('company', 'title', 'kind', 'locations', 'apply_url', 'source_id')})
