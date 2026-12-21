"""Apply the explicit structured source exclusions before a sync becomes visible.

Only structured source fields decide here: a doctoral-only degrees list, a
foreign-only set of locations and an explicit sponsorship label. Titles and
descriptions, including the occupations, doctoral, postdoctoral and citizenship
requirements they state, are judged by initial screening (`luna_screening.py`).
"""
import json
import time

from .posting_request import register_posting_match
from .posting_fields import fingerprint, safe_url
from .scope import discovery_scope
from .sponsorship import restriction
from .geography import non_us_only, screening_locations
from .education import restriction as education_restriction


def supported(reason, sources):
    """Whether a structured source field still supports a sync removal."""
    if reason == 'non_us_only': return non_us_only(screening_locations(sources))
    if reason == 'phd': return bool(education_restriction(sources))
    if reason in {'no_sponsorship', 'citizenship'}: return bool(restriction(sources))
    return False


def screen_titles(connection, job_ids=None, now=None):
    """Uses the caller's transaction; preserves applications and permanent tags."""
    now = time.time() if now is None else now
    scope, values = discovery_scope(now)
    # Read all sources for each selected posting, including the other
    # streams. Start from the supplied IDs so a small update never scans
    # every active listing. A full rescreen uses the ordinary active index.
    tables = 'observations o JOIN search_index s USING(stream,source_id)'
    if job_ids is not None:
        tables = ('json_each(?) batch CROSS JOIN observations o ON o.job_id=batch.value '
                  'CROSS JOIN search_index s USING(stream,source_id)')
        values = [json.dumps(sorted(set(job_ids))), *values]
    rows = connection.execute(f"""
        SELECT o.job_id,s.kind,o.payload,q.state,q.reason,q.fingerprint,q.version
        FROM {tables} JOIN applications a ON a.job_id=o.job_id
        LEFT JOIN job_screening q ON q.job_id=o.job_id AND q.kind=s.kind
        WHERE {scope} AND o.present=1 AND s.active=1 AND s.visible=1
        AND a.status='not_started' AND a.version=0 AND q.manual_keep IS NOT 1
        AND (q.state IS NOT 'trash' OR (
            q.manual_keep=0 AND q.reason IN ('non_us_only','no_sponsorship','citizenship','phd')
            AND (SELECT actor FROM audit WHERE job_id=o.job_id AND event='screening'
                 AND json_extract(payload,'$[1]')=s.kind ORDER BY id DESC LIMIT 1)
                IN ('sync-location-rule','sync-sponsorship-rule','sync-degree-rule','sync-title-rule')))
        ORDER BY s.posted_at,s.rowid""", values)
    grouped = {}
    for row in rows:
        group = grouped.setdefault((row['job_id'],row['kind']), (row, []))
        group[1].append(json.loads(row['payload']))
    counts = {'newgrad':0,'internship':0}
    observed_at = time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime(now))
    for (jid,kind), (prior, sources) in grouped.items():
        old_version = prior['version'] or 0
        if prior['state'] == 'trash':
            # An automatic exclusion can reopen only if its evidence
            # disappeared and the actual sources have changed.
            if supported(prior['reason'], sources):
                continue
            token = fingerprint(sources)
            if token == prior['fingerprint']:
                continue
            detail = '当前来源的自动排除依据已变化，重新初筛。'
            connection.execute("""UPDATE job_screening SET state='pending',reason='',detail=?,evidence='[]',
                fingerprint=?,reviewed_at=?,expires_at=NULL,version=version+1 WHERE job_id=? AND kind=?""",
                (detail,token,now,jid,kind))
            payload = [jid,kind,'pending','',detail,[],token,old_version,'sync-location-rule']
            connection.execute("INSERT INTO audit(job_id,event,actor,created,payload) VALUES(?,'screening','sync-location-rule',?,?)",
                               (jid,now,json.dumps(payload)))
            old_version += 1
        education = education_restriction(sources)
        match = education[0] if education and safe_url(education[0].get('source_url')) else None
        location_match = not match and non_us_only(screening_locations(sources))
        restricted = restriction(sources) if not match and not location_match else None
        if location_match:
            match = next((s for s in sources if s.get('locations') and safe_url(s.get('source_url'))), None)
        elif restricted:
            match = restricted[0] if safe_url(restricted[0].get('source_url')) else None
        if not match: continue
        reason = 'non_us_only' if location_match else restricted[2] if restricted else 'phd'
        quote = match['locations'][0] if location_match else restricted[1] if restricted else education[1]
        evidence = [{'url':match['source_url'],'quote':quote,'observed_at':observed_at}]
        if reason=='phd':
            detail = '来源学历字段只列博士学位，按用户要求在采集阶段自动删除。'
        elif reason=='non_us_only':
            detail = '来源明确仅列出美国境外地点：' + '；'.join(screening_locations(sources)) + '。按用户要求排除，FAANG+ 也不豁免。'
        else:
            detail = '来源明确标注不提供 sponsorship。' if reason=='no_sponsorship' else '来源明确要求美国公民身份。'
        token = fingerprint(sources)
        connection.execute('''INSERT INTO job_screening VALUES(?,?,?,?,?,?,?,?,?,?,0)
            ON CONFLICT(job_id,kind) DO UPDATE SET state=excluded.state,reason=excluded.reason,
            detail=excluded.detail,evidence=excluded.evidence,fingerprint=excluded.fingerprint,
            reviewed_at=excluded.reviewed_at,expires_at=excluded.expires_at,version=excluded.version''',
            (jid,kind,'trash',reason,detail,json.dumps(evidence),token,now,now+86400,old_version+1))
        actor=('sync-degree-rule' if reason=='phd' else 'sync-location-rule' if location_match
               else 'sync-sponsorship-rule')
        payload = [jid,kind,'trash',reason,detail,evidence,token,old_version,actor]
        connection.execute("INSERT INTO audit(job_id,event,actor,created,payload) VALUES(?,'screening',?,?,?)",
                           (jid,actor,now,json.dumps(payload)))
        counts[kind] += 1
    return counts


def reopen_automatic_reviews(connection):
    """Explicit policy backfill; never resurrect owner removals or processed jobs.

    Idempotent per policy: interrupted/continued backfills do not erase new reviews.
    Fresh initial gates immediately reapply before any model work starts.
    """
    from .screening_policy import POLICY
    if connection.execute("SELECT 1 FROM audit WHERE event='screening_policy_backfill' AND payload=?",(POLICY,)).fetchone():
        return
    rows=connection.execute("""SELECT q.* FROM job_screening q JOIN applications a ON a.job_id=q.job_id
        WHERE q.state IN ('trash','review') AND q.manual_keep=0 AND q.reason!='manual'
        AND a.status='not_started' AND a.version=0
        AND (SELECT actor FROM audit WHERE job_id=q.job_id AND event='screening'
             AND json_extract(payload,'$[1]')=q.kind ORDER BY id DESC LIMIT 1)
            IN ('gpt-6-luna','sync-title-rule','sync-location-rule','sync-sponsorship-rule')""").fetchall()
    now=time.time()
    for row in rows:
        connection.execute("""UPDATE job_screening SET state='pending',reason='',detail='初筛规则已更新，重新评估',
            evidence='[]',reviewed_at=?,expires_at=NULL,version=version+1 WHERE job_id=? AND kind=?""",
            (now,row['job_id'],row['kind']))
        connection.execute("INSERT INTO audit(job_id,event,actor,created,payload) VALUES(?,'screening_policy_reopen','owner-policy-update',?,?)",
            (row['job_id'],now,json.dumps({'kind':row['kind'],'policy':POLICY,'previous_version':row['version']})))
    connection.execute("INSERT INTO audit(event,actor,created,payload) VALUES('screening_policy_backfill','owner-policy-update',?,?)",(now,POLICY))


def replay_unread(connection, facts_policy):
    """One fallback pass per policy on waiting roles without a current JD verdict."""
    from .screening_policy import POLICY
    register_posting_match(connection)
    key = POLICY + ':' + facts_policy
    event = 'screening_unread_replay'
    if connection.execute('SELECT 1 FROM audit WHERE event=? AND payload=?', (event, key)).fetchone():
        return 0
    rows = connection.execute("""SELECT q.job_id,q.kind,q.version FROM board_jobs b
        JOIN applications a ON a.job_id=b.job_id
        JOIN job_screening q ON q.job_id=b.job_id AND q.kind=b.kind
        WHERE b.active=1 AND b.foreign_only=0 AND a.status='not_started' AND a.version=0
          AND q.state IN ('keep','review') AND q.manual_keep=0
          AND NOT EXISTS (SELECT 1 FROM job_details d WHERE d.job_id=b.job_id AND d.status='ok'
              AND same_posting(d.url,json_extract(b.payload,'$.apply_url')) AND d.facts_policy=?
              AND json_extract(d.facts,'$.exclusion') IS NOT NULL)""", (facts_policy,)).fetchall()
    now = time.time()
    for job_id, kind, version in rows:
        connection.execute("""UPDATE job_screening SET state='pending',reason='',detail='无当前 JD 判断，按来源重新初筛',
            evidence='[]',reviewed_at=?,expires_at=NULL,version=version+1 WHERE job_id=? AND kind=?""",
            (now, job_id, kind))
        connection.execute("INSERT INTO audit(job_id,event,actor,created,payload) VALUES(?,'screening_policy_reopen','owner-policy-update',?,?)",
                           (job_id, now, json.dumps(dict(kind=kind, policy=key, previous_version=version))))
    connection.execute("INSERT INTO audit(event,actor,created,payload) VALUES(?,'owner-policy-update',?,?)",
                       (event, now, key))
    return len(rows)
