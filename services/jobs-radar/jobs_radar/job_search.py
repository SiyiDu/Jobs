"""Read job details and search the source catalogue. The board owns tier ordering."""
import json
import time

from .scope import discovery_scope
from .sources import source_health

STATES = {"not_started", "in_progress", "needs_input", "submitted_unconfirmed", "submitted", "retryable_failure", "skipped"}


def get_jobs(connect, ids, include_raw=False):
    if len(ids) > 100:
        raise ValueError("At most 100 job IDs")
    if not ids:
        return []
    with connect(read_only=True) as c:
        c.execute('BEGIN')
        requested = json.dumps(ids)
        aliases = {r['alias_id']: r['canonical_id'] for r in c.execute(
            'SELECT alias_id,canonical_id FROM job_aliases WHERE alias_id IN (SELECT value FROM json_each(?))', (requested,))}
        canonical = list(dict.fromkeys(aliases.get(jid, jid) for jid in ids))
        return _job_rows(c, canonical, include_raw=include_raw)

def _job_rows(c, ids, *, include_raw=False, matching_rows=None):
    selection = json.dumps(ids)
    jobs = {r['id']: dict(r) for r in c.execute("""SELECT j.*,a.status,a.version,a.detail,a.evidence
        FROM jobs j JOIN applications a ON j.id=a.job_id WHERE j.id IN (SELECT value FROM json_each(?))""", (selection,))}
    for job in jobs.values():
        job['evidence'] = json.loads(job['evidence'])
        job['all_sources'] = []
        if matching_rows is not None:
            job['matched_sources'] = []
    for source in c.execute("""SELECT rowid,* FROM observations WHERE job_id IN (SELECT value FROM json_each(?))
                            ORDER BY stream,rowid""", (selection,)):
        job = jobs.get(source['job_id'])
        if job is None: continue
        value = {**json.loads(source['payload']), **{k:source[k] for k in ('stream','first_seen','last_seen')}, 'present':bool(source['present'])}
        if not include_raw: value.pop('raw', None)
        job['all_sources'].append(value)
        if matching_rows is not None:
            value.pop('description', None)
            if source['rowid'] not in matching_rows: continue
            streams = job['matched_sources']
            if not streams:
                job.update({k: value.get(k) for k in ('title','company','locations','kind','apply_url','source_url','posted_at','time_precision')})
            if not streams or streams[-1] != source['stream']:
                streams.append(source['stream'])
    return [jobs[jid] for jid in ids if jid in jobs]

def search(connect, *, text="", location="", kind=None, sources=None, categories=None,
           posted_within_hours=None, active_only=True,
           statuses=None, limit=25, cursor=None):
    if not 1 <= limit <= 100:
        raise ValueError("limit must be 1..100")
    if posted_within_hours is not None and posted_within_hours <= 0:
        raise ValueError("posted_within_hours must be positive")
    if statuses is not None and not set(statuses) <= STATES:
        raise ValueError("Unknown application status")
    scope, values = discovery_scope()
    conditions = [scope, "NOT EXISTS (SELECT 1 FROM job_screening q WHERE q.job_id=s.job_id AND q.kind=s.kind AND q.state='trash')"]
    if cursor:
        conditions.append("s.job_id>?"); values.append(cursor)
    if active_only:
        conditions.append("o.present=1 AND s.active=1 AND s.visible=1")
    if location:
        conditions.append("instr(s.locations,?)>0"); values.append(location.casefold())
    if text:
        conditions.append("instr(s.title_company,?)>0"); values.append(text.casefold())
    if kind:
        conditions.append("s.kind=?"); values.append(kind)
    for column, items in [("a.status", statuses), ("s.source", sources), ("s.category", categories)]:
        if items is not None:
            conditions.append(column + " IN (" + ",".join("?" for _ in items) + ")"); values.extend(items)
    if posted_within_hours is not None:
        conditions.append("s.posted_at>=?"); values.append(time.time() - posted_within_hours * 3600)
    with connect(read_only=True) as c:
        c.execute('BEGIN')
        if statuses is not None and 'not_started' in statuses:
            from .dover_identity import held_jobs
            conditions.append("(a.status!='not_started' OR s.job_id NOT IN (SELECT value FROM json_each(?)))")
            values.append(json.dumps(held_jobs(c)))
        rows = c.execute("""SELECT s.job_id,json_group_array(o.rowid) AS matches
            FROM search_index s JOIN observations o USING(stream,source_id)
            JOIN applications a ON a.job_id=s.job_id WHERE """ + " AND ".join(conditions) +
            " GROUP BY s.job_id ORDER BY s.job_id LIMIT ?", [*values, limit + 1]).fetchall()
        page = rows[:limit]
        ids = [r['job_id'] for r in page]
        matches = {rowid for r in page for rowid in json.loads(r['matches'])}
        jobs = _job_rows(c, ids, matching_rows=matches) if ids else []
        sources = source_health(c)
    return {"jobs": jobs, "next_cursor": ids[-1] if len(rows) > limit else None,
            "data_as_of": min((s["last_success"] for s in sources if s["last_success"]), default=None),
            "source_health": sources, "location_semantics": "case-insensitive substring; not geographic verification"}

def filter_options(connect):
    scope, values = discovery_scope()
    with connect(read_only=True) as c:
        return {"kinds": [{"value": "newgrad", "label": "全职"}, {"value": "internship", "label": "实习"}],
                "categories": [dict(r) for r in c.execute(f"""SELECT s.source,s.kind,s.category,count(DISTINCT s.job_id) AS count
                    FROM search_index s JOIN observations o USING(stream,source_id)
                    WHERE o.present=1 AND s.active=1 AND s.visible=1
                    AND {scope} AND NOT EXISTS (SELECT 1 FROM job_screening q WHERE q.job_id=s.job_id AND q.kind=s.kind AND q.state='trash')
                    GROUP BY s.source,s.kind,s.category ORDER BY s.source,s.kind,s.category""", values)],
                "application_statuses": sorted(STATES), "default_filters": {"sources": ["simplify", "speedyapply", "vanshb03"], "posted_within_hours": None, "location": "", "active_only": True}}
