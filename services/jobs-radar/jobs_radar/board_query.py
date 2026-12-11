"""One SQL predicate for paginated jobs and filter counts."""
from collections import Counter
import base64
import json
import math
import time

from .application_progress import job_progress_value
from .job_priority import comparison, fit_tier, order, parse, priority, recent_by_company, salary
from .job_details import MAX_ATTEMPTS, POLICY, RETRY_AFTER
from . import company_directions, h1b_records, posting_requirements, title_families, title_levels
from .recruiting import authorized_mailbox, email_url, STAGES
from .scope import discovery_scope
from .dover_identity import held_jobs


# Membership is shared by the total and the rows on a page. Joining ranking
# evidence just to count forces SQLite to probe unrelated tables for each job.
MEMBER_COLUMNS = """b.*,a.status,a.version AS application_version,
        q.state AS review_state,q.expires_at,q.manual_keep,q.version AS review_version,
        q.reason AS review_reason,q.reviewed_at,
        CASE WHEN json_extract(a.progress,'$.stage')='applied' AND json_extract(a.progress,'$.receipt_confirmed')
            THEN 'received' ELSE json_extract(a.progress,'$.stage') END AS progress_stage"""
MEMBER_JOINS = """FROM board_jobs b JOIN applications a ON a.job_id=b.job_id
    LEFT JOIN job_screening q ON q.job_id=b.job_id AND q.kind=b.kind"""
MEMBERS = f'WITH board AS (SELECT {MEMBER_COLUMNS} {MEMBER_JOINS}) '
BASE = f"""WITH board AS (
    SELECT {MEMBER_COLUMNS},a.detail AS application_detail,a.confirmed_at,a.submission_error,
        a.progress,cd.choice AS company_direction,cd.probabilities AS direction_probabilities,cd.actor AS direction_actor,
        (a.status IN ('submitted','submitted_unconfirmed') AND u.version=a.version AND u.expires>?) AS can_undo_submission,
        CASE WHEN f.fingerprint=b.fingerprint AND f.family!='unknown' THEN f.family ELSE {title_families.COLUMN} END AS role_family,
        CASE WHEN f.fingerprint=b.fingerprint AND f.family!='unknown' THEN 'duties'
            WHEN {title_families.COLUMN}!='unknown' THEN 'title' ELSE 'unknown' END AS role_basis,
        CASE WHEN q.job_id IS NULL OR (q.fingerprint IS NOT b.fingerprint AND q.state!='trash' AND coalesce(q.manual_keep,0)=0)
            THEN 'pending' ELSE q.state END AS screening,
        CASE WHEN q.job_id IS NOT NULL THEN json_object('job_id',q.job_id,'kind',q.kind,'state',q.state,
            'reason',q.reason,'detail',q.detail,'evidence',q.evidence,'fingerprint',q.fingerprint,
            'reviewed_at',q.reviewed_at,'expires_at',q.expires_at,'version',q.version,'manual_keep',q.manual_keep) END AS review,
        {posting_requirements.FACTS} AS job_facts,
        CASE WHEN d.facts IS NOT NULL THEN CASE WHEN d.facts_policy='{POLICY}' THEN '已分析' ELSE '待更新' END
            WHEN d.status='ok' THEN CASE WHEN d.facts_policy='{POLICY}' THEN '提取失败' ELSE '待提取' END
            WHEN d.status='error' AND d.attempts<{MAX_ATTEMPTS} THEN '待重试'
            WHEN d.status IS NULL THEN '待读取' ELSE '未读到正文' END AS analysis,
        CASE WHEN d.status='error' AND d.attempts<{MAX_ATTEMPTS} THEN d.fetched_at+{RETRY_AFTER} END AS retry_after,
        {title_levels.COLUMN}
    {MEMBER_JOINS}
    LEFT JOIN job_role_family f ON f.job_id=b.job_id AND f.kind=b.kind
    LEFT JOIN company_directions cd ON cd.company_key=b.company_key
    LEFT JOIN owner_submission_undo u ON u.job_id=b.job_id
    LEFT JOIN job_details d ON d.job_id=b.job_id
    {title_levels.JOIN}
) """

# A role already started keeps its place in the list whatever its cautions say.
STARTED = "(status!='not_started' OR application_version>0)"
PRIORITY_ARGS = (f'kind,title,title_level,role_family,company_direction,direction_probabilities,'
                 f'manual_keep,{STARTED},job_facts')
RANK = f'board_rank({PRIORITY_ARGS},company_key)'
VISIBLE = ("coalesce(review_state,'')!='trash'",
           "NOT (foreign_only=1 AND status='not_started' AND application_version=0 AND coalesce(manual_keep,0)=0)")
UNSUBMITTED = "status NOT IN ('submitted','submitted_unconfirmed')"
SAFE_TO_QUEUE = 'job_id NOT IN (SELECT value FROM json_each(?))'


def scope(kind, include_history=False, trash=False):
    # Deleted jobs stay listed and restorable whatever their age or source state.
    return ('kind=? AND (active=1' + (' OR application_version>0' if include_history else '')
            + (" OR review_state='trash'" if trash else '') + ')', [kind])


def hydrate(rows, c, *, public=False, recent=None, h1b=None, ranking='classic'):
    mailbox = authorized_mailbox(c,required=False)
    result = []
    for row in rows:
        item = json.loads(row['payload'])
        item.update({name:row[name] for name in ('status','application_version','application_detail',
                    'role_family','role_basis','screening')})
        item.update(can_undo_submission=bool(row['can_undo_submission']),
                    review_version=row['review_version'] or 0,
                    review=json.loads(row['review']) if row['review'] else None,
                    progress=job_progress_value(row['job_id'],row['progress']))
        if item['progress']:
            p=item['progress'];p['email_url']=email_url(p['message_id'],mailbox) if p['message_id'] else None
        if public:
            started=row['status']!='not_started' or row['application_version']>0
            item.update(comparison(row, started))
            item.update(tier=item[ranking+'_tier'], retry_after=row['retry_after'], salary=salary(row['job_facts']),
                        work_quote=parse(row['job_facts']).get('primary_work_quote'),
                        company_direction=company_directions.view(row['company_direction'],row['direction_probabilities'],row['direction_actor']),
                        company_recent_applications=(recent or {}).get(row['company_key'],0),
                        company_h1b=(h1b or {}).get(row['company_key']))
            item.pop('all_sources',None)
            if item['review']:
                item['review']['evidence']=json.loads(item['review']['evidence'])
        result.append(item)
    return result


def ranking_snapshot(c, job_id, kind=None):
    """The tier, reasons and company direction the job has in the list of roles
    not yet started, or None for a job that is not on the board."""
    row = c.execute(BASE+'SELECT * FROM board WHERE job_id=? ORDER BY kind=? DESC,active DESC,kind LIMIT 1',
                    [time.time(),job_id,kind]).fetchone()
    if row is None: return None
    scores = comparison(row, False)
    return {'tier':scores.pop('classic_tier'),'reasons':scores.pop('tier_reasons'), **scores,
            'policy':'work-v1','kind':row['kind'],'recorded_at':time.time(),
            'company_direction':company_directions.view(row['company_direction'],row['direction_probabilities'],row['direction_actor']),
            'company_h1b':h1b_records.views(c,[row['company_key']]).get(row['company_key'])}


def source_evidence(c, result, kind):
    by_id={r['id']:r for r in result}
    for row in result: row['all_sources']=[]
    if not result: return result
    discovery, discovery_values=discovery_scope()
    for source in c.execute('''SELECT o.job_id,o.payload FROM observations o
            JOIN board_jobs b ON b.job_id=o.job_id AND b.kind=?
            LEFT JOIN search_index s USING(stream,source_id)
            WHERE b.job_id IN (SELECT value FROM json_each(?)) AND (
                (b.active=1 AND s.kind=? AND o.present=1 AND s.active=1 AND s.visible=1 AND '''+discovery+''')
                OR (b.active=0 AND json_extract(o.payload,'$.kind')=?))''',
            [kind,json.dumps(list(by_id)),kind,*discovery_values,kind]):
        by_id[source['job_id']]['all_sources'].append(json.loads(source['payload']))
    for row in result:
        row['all_sources'].sort(key=lambda s:({'simplify':0,'speedyapply':1,'vanshb03':2}.get(s['source'],9),s.get('source_id','')))
    return result


def rows(store, kind, include_history=False):
    clause, values = scope(kind,include_history)
    with store.connect(board_snapshot=True) as c:
        return source_evidence(c,hydrate(c.execute(BASE+'SELECT * FROM board WHERE '+clause,[time.time(),*values]),c),kind)


def queue(store, kind, limit, cursor):
    clause, values = scope(kind)
    clause += " AND status='not_started' AND application_version=0 AND screening='pending' AND coalesce(manual_keep,0)=0"
    if cursor:
        clause += ' AND job_id>?'
        values.append(cursor)
    with store.connect(board_snapshot=True) as c:
        selected = c.execute(BASE+'SELECT * FROM board WHERE '+clause+' ORDER BY job_id LIMIT ?', [time.time(),*values,limit]).fetchall()
        return source_evidence(c,hydrate(selected,c),kind)


def week(c, kind, now):
    """Seven rolling days by discovery, before personal board filters. Each job has one destination."""
    from .store import Store
    since = now - 7 * 86400
    scope_sql, params = discovery_scope(now)
    rows = c.execute(BASE + f'''
        SELECT board.*, {STARTED} AS started, source_rows,
            CASE WHEN active=0 THEN '未开放'
                 WHEN review_state='trash' THEN '已删除'
                 WHEN NOT ({UNSUBMITTED}) THEN CASE WHEN confirmed_at IS NOT NULL THEN '已确认'
                     WHEN submission_error IS NOT NULL THEN '提交后报错' ELSE '已尝试待确认' END
                 WHEN NOT ({VISIBLE[1]}) THEN '仅限海外'
                 WHEN NOT ({SAFE_TO_QUEUE}) THEN '岗位身份待核实'
                 ELSE '待投' END AS destination
        FROM board JOIN (
            SELECT s.job_id, count(*) AS source_rows FROM search_index s
            WHERE s.kind=? AND {scope_sql} GROUP BY s.job_id
        ) USING(job_id) WHERE kind=? AND added_at BETWEEN ? AND ? ORDER BY added_at DESC,job_id''',
        [now, json.dumps(held_jobs(c)), kind, *params, kind, since, now])
    destinations, analysis, reasons, sources = Counter(), Counter(), Counter(), Counter()
    tiers = {'classic': [0,0,0], 'fit': [0,0,0]}
    total = 0
    oldest = None
    for row in rows:
        total += row['source_rows']
        destinations[row['destination']] += 1
        if row['destination'] != '待投': continue
        scores = comparison(row, row['started'])
        for key in tiers: tiers[key][scores[key+'_tier']-1] += 1
        analysis[row['analysis']] += 1
        sources[' + '.join(sorted(json.loads(row['payload'])['sources']))] += 1
        if scores['fit_tier'] == 3: reasons[scores['fit_reason']] += 1
        if row['analysis'] in ('待读取','待重试','待提取','待更新') and not row['started']:
            oldest = row['added_at']
    health = [{k: s[k] for k in ('stream','stale','last_success')} for s in Store._source_health(c)
              if s['stream'].endswith(':'+kind)]
    return dict(kind=kind, added_since=since, as_of=now, source_rows=total, unique=sum(destinations.values()),
                destinations=destinations, analysis=analysis, tiers=tiers, third_reasons=reasons,
                sources=sources, oldest_pending=oldest, health=health)


def tier_for(ranking):
    if ranking == 'fit': return fit_tier
    if ranking == 'classic': return lambda *args: priority(*args)[0]
    raise ValueError('Unknown ranking')


def schedule(store, *, kind, tiers, status, limit, cursor, ranking='classic', added_since=None, weekly=False):
    """Compact projection of the active unsubmitted board, in publication order."""
    if not 1 <= limit <= 100:
        raise ValueError('limit must be 1..100')
    tiers = [1, 2, 3] if tiers is None else sorted(set(tiers))
    if not tiers or any(tier not in {1, 2, 3} for tier in tiers):
        raise ValueError('Choose at least one tier from 1, 2, 3')
    tier = tier_for(ranking)
    query = [kind, tiers, status]
    if ranking != 'classic' or added_since is not None: query.extend([ranking, added_since])
    base, values = scope(kind)
    candidates = [base, *VISIBLE, UNSUBMITTED]
    if added_since is not None:
        if not math.isfinite(added_since) or added_since < 0: raise ValueError('Invalid added date')
        candidates.append('added_at>=?')
        values.append(added_since)
    candidates.append(SAFE_TO_QUEUE)
    if status == 'started':
        candidates.append(STARTED)
    elif status == 'not_started':
        candidates.append('NOT ' + STARTED)
    elif status != 'unsubmitted':
        raise ValueError('Invalid board status')

    source = BASE + f''', ranked AS (
        SELECT job_id,status,{STARTED} AS started, payload,kind,title,title_level,role_family,
               company_direction,direction_probabilities,manual_keep,job_facts,analysis,retry_after,
               json_extract(payload,'$.posted_at') AS posted_at,
               board_tier({PRIORITY_ARGS}) AS tier
        FROM board WHERE {' AND '.join(candidates)}
    ) '''
    # Every priority is in 1..3. Counting an unfiltered board needs no title or posting judgment.
    tier_filter = tiers if len(tiers) < 3 else []
    selected_tiers = 'tier IN (' + ','.join('?' for _ in tier_filter) + ')' if tier_filter else '1'
    after, seek = '', []
    if cursor is not None:
        posted, job_id = schedule_anchor(cursor, query)
        if posted is None:
            after, seek = ' AND posted_at IS NULL AND job_id>?', [job_id]
        else:
            after = ' AND (posted_at IS NULL OR posted_at<? OR (posted_at=? AND job_id>?))'
            seek = [posted, posted, job_id]
    with store.connect(board_snapshot=True) as c:
        params = [time.time(), *values, json.dumps(held_jobs(c)), *tier_filter]
        c.create_function('board_tier', 9, tier, deterministic=True)
        if tier_filter:
            total = c.execute(source + 'SELECT count(*) FROM ranked WHERE ' + selected_tiers, params).fetchone()[0]
        else:
            total = c.execute(MEMBERS + 'SELECT count(*) FROM board WHERE ' + ' AND '.join(candidates), params[1:]).fetchone()[0]
        rows = c.execute(source + 'SELECT * FROM ranked WHERE ' + selected_tiers + after
                         + ' ORDER BY posted_at DESC,job_id LIMIT ?', [*params, *seek, limit + 1]).fetchall()
        summary = week(c, kind, time.time()) if weekly and not cursor else None
    jobs = []
    for row in rows[:limit]:
        payload = json.loads(row['payload'])
        jobs.append({**{key: payload[key] for key in ('id','kind','title','company','locations','apply_url','source_url','posted_at','added_at')},
                     **comparison(row, row['started']), 'retry_after': row['retry_after'],
                     'tier': row['tier'], 'status': row['status'], 'started': bool(row['started'])})
    next_cursor = None
    if len(rows) > limit:
        last = jobs[-1]
        anchor = json.dumps([query, last['posted_at'], last['id']], separators=(',', ':')).encode()
        next_cursor = base64.urlsafe_b64encode(anchor).decode('ascii')
    return {'jobs': jobs, 'total': total, 'next_cursor': next_cursor, 'ranking': ranking,
            'order': 'posted_at desc, job_id', 'added_since': added_since, 'tiers': tiers, 'status': status,
            **({'week': summary} if summary else {})}


def schedule_anchor(cursor, query):
    try:
        if len(cursor) > 256:
            raise ValueError
        saved_query, posted, job_id = json.loads(base64.b64decode(cursor, altchars=b'-_', validate=True))
        if (saved_query != query or not isinstance(job_id, str) or not 1 <= len(job_id) <= 64
                or posted is not None and (type(posted) not in {int, float} or not math.isfinite(posted))):
            raise ValueError
    except (ValueError, TypeError, OverflowError, RecursionError):
        raise ValueError('Use next_cursor from the same board query') from None
    return posted, job_id


def listing(store, *, kind, view, status, text,
            page, page_size, added_since, added_before,
            excluded_companies,
            removal='', removed_since=None, count_only=False, ranking='classic', preferred_location=''):
    tier = tier_for(ranking)
    if len(preferred_location) > 100: raise ValueError('Preferred location too long')
    now = time.time()
    base, values = scope(kind,view=='jobs' and status not in {'not_started','recent','unsubmitted'},view=='trash')
    conditions = [base]
    if view=='trash':
        conditions.append("review_state='trash'")
        # Everything the person did not delete themselves is an automatic removal.
        if removal: conditions.append("coalesce(review_reason,'')"+('=' if removal=='manual' else '!=')+"'manual'")
        if removed_since is not None: conditions.append('reviewed_at>=?');values.append(removed_since)
    else:
        conditions.extend(VISIBLE)
        if excluded_companies:
            conditions.append('NOT EXISTS (SELECT 1 FROM board_source_companies sc WHERE sc.job_id=board.job_id AND sc.kind=board.kind AND sc.company_key IN ('+','.join('?' for _ in excluded_companies)+'))')
            values.extend(sorted(excluded_companies))
        if added_since is not None: conditions.append('added_at>=?');values.append(added_since)
        if added_before is not None: conditions.append('added_at<?');values.append(added_before)
        if status in STAGES: conditions.append('progress_stage=?');values.append(status)
        elif status=='unsubmitted': conditions.append(UNSUBMITTED)
        elif status not in {'','recent'}: conditions.append('status=?');values.append(status)
    if text: conditions.append('instr(text_search,?)>0');values.append(text.casefold())
    ranked = view!='trash' and status in {'not_started','unsubmitted'}
    with store.connect(board_snapshot=True) as c:
        if ranked:
            conditions.append(SAFE_TO_QUEUE)
            values.append(json.dumps(held_jobs(c)))
        candidates = ' AND '.join(conditions)
        params = [now,*values]
        totals = c.execute(MEMBERS+'SELECT status,count(*) AS n FROM board WHERE '
                           +candidates+' GROUP BY status',values).fetchall()
        application_counts = {'submitted':0,'not_started':0}
        for row in totals:
            application_counts[row['status']]=row['n']
        result = {'total':sum(row['n'] for row in totals),'application_counts':application_counts}
        if count_only: return result
        recent = recent_by_company(c, now)
        h1b = h1b_records.views(c)
        no_h1b = h1b_records.last(h1b)
        def rank(*args):
            company = args[-1]
            return order(tier(*args[:-1]),
                         recent.get(company, 0), company in no_h1b)
        c.create_function('board_rank',10,rank,deterministic=True)
        tie = ''
        if ranked and preferred_location.strip():
            tie = '(instr(location_search,?)>0) DESC,'
            params.append(preferred_location.casefold().strip())
        ordering = ('reviewed_at IS NULL,reviewed_at DESC,job_id' if view=='trash'
                    else (RANK+','+tie if ranked else '')+'added_at DESC,job_id')
        selected = c.execute(BASE+'SELECT * FROM board WHERE '+candidates+' ORDER BY '+ordering+' LIMIT ? OFFSET ?',
                             [*params,page_size,(page-1)*page_size]).fetchall()
        result.update(jobs=hydrate(selected,c,public=True,recent=recent,h1b=h1b,ranking=ranking),
                      page=page,page_size=page_size,ranking=ranking,order=('tier, company, '+('location, ' if tie else '')
                      if ranked else '')+('reviewed_at desc' if view=='trash' else 'added_at desc')+', job_id')
    return result
