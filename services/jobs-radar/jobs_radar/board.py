"""Private board and screening share canonical jobs and the application ledger."""
import hashlib
import json
import math
import re
import time
from urllib.parse import urlsplit

from .scope import discovery_scope
from .geography import non_us_only, screening_locations
from .role_families import FAMILIES
from .intern_companies import normalize_company

KINDS = {'newgrad', 'internship'}
REASONS = {'phd', 'data_analyst', 'data_science', 'off_target_role', 'non_us_only', 'no_sponsorship', 'citizenship', 'clearance', 'manual'}
from .screening_policy import RULES


def safe_url(value):
    p = urlsplit(value or '')
    return p.scheme in {'https', 'http'} and bool(p.hostname) and not p.username and not p.password


def engineering_title(title):
    # Optional title-based browsing filter, never an eligibility or deletion rule.
    if re.search(r'\b(?:salesforce|cobol|mainframe|support|field service|sales|marketing|pricer|business analyst|data analytics|data governance|reporting|gis|geospatial)\b',title,re.I):
        return False
    return bool(re.search(r'\b(?:software|developer|development|devops|sre|site reliability|backend|frontend|full[ -]?stack|quantitative|quant|trading|machine learning)\b|\bAI\b.*\b(?:engineer|engineering|frameworks|applications|development)\b|\bdata[\s-]+engineer(?:ing|s)?\b',title,re.I))

def fingerprint(sources):
    # Ages, sync timestamps and source ordering must not requeue unchanged roles.
    fields = ['title','company','locations','description','degrees','sponsorship','h1b','apply_url','category']
    values = sorted({json.dumps({k:s.get(k) for k in fields}, sort_keys=True, ensure_ascii=False) for s in sources})
    return hashlib.sha256(json.dumps(values).encode()).hexdigest()

# Older pages keep working until refreshed; ranking replaced these filters.
RETIRED_FILTERS = {'region', 'compact', 'intern_companies', 'exclude_data_engineering',
                   'company_filter', 'company_newgrad', 'company_internship'}


def current(filters):
    return {k: v for k, v in filters.items() if k not in RETIRED_FILTERS}



def restore_posting(c, job_id, kind):
    """The other deleted rows of a posting being restored: its other kind and the
    source aliases job_match.resolve groups with it (the same posting identity)."""
    from .job_match import job_index, posting_key
    group, index = {job_id}, None
    for (url,) in c.execute("SELECT DISTINCT json_extract(payload,'$.apply_url') FROM observations WHERE job_id=?", (job_id,)):
        key = posting_key(url, c) if url else None
        if key:
            index = index if index is not None else job_index(c)
            group |= index.get(key, set())
    marks = ','.join('?' for _ in group)
    return [dict(r) for r in c.execute(f"SELECT * FROM job_screening WHERE job_id IN ({marks}) AND state='trash'", sorted(group))
            if not (r['job_id'] == job_id and r['kind'] == kind)]

class Board:
    def __init__(self, store):
        self.store = store

    def _rows(self, kind, include_history=False):
        if kind not in KINDS:
            raise ValueError('Choose full-time or internship')
        from .board_query import rows
        return rows(self.store,kind,include_history)

    def list(self, *args, **filters):
        if 'summary_only' in filters:
            raise ValueError('Unsupported list option')
        return self._listing(*args, **current(filters))

    def _listing(self, kind='newgrad', view='jobs', text='', category='', location='', status='not_started', group='', screening='', page=1, page_size=50, added_since=None, added_before=None, exclude_titles='', roles='', exclude_companies='', summary_only=False, removal='', removed_since=None):
        selected_roles = set(roles.split(',')) if roles else FAMILIES
        if selected_roles - (FAMILIES | {'none'}): raise ValueError('Invalid role family')
        if len(exclude_companies)>1000: raise ValueError('Excluded company names are too long')
        excluded_companies={normalize_company(v) for v in re.split('[,，;；\n]',exclude_companies) if v.strip()}
        if len(excluded_companies)>20: raise ValueError('Use at most 20 excluded companies')
        if len(exclude_titles)>256: raise ValueError('Excluded keywords are too long')
        keywords=[v.strip() for v in re.split('[,，;；\n]',exclude_titles) if v.strip()]
        if len(keywords)>12: raise ValueError('Use at most 12 excluded keywords')
        title_patterns=[re.compile(r'(?<!\w)'+re.escape(v)+r'(?!\w)',re.I) for v in keywords]
        if view not in {'jobs','trash','not_recommended'} or page < 1 or not 1 <= page_size <= 100:
            raise ValueError('Invalid page or view')
        if any(t is not None and (not math.isfinite(t) or t<0) for t in (added_since,added_before)):
            raise ValueError('Invalid added date timestamp')
        if added_since is not None and added_before is not None and added_before<=added_since:
            raise ValueError('Invalid added date range')
        if removal not in {'','automatic','manual'}:
            raise ValueError('Invalid removal filter')
        if removed_since is not None and (not math.isfinite(removed_since) or removed_since<0):
            raise ValueError('Invalid removal date timestamp')
        if view!='trash' and (removal or removed_since is not None):
            raise ValueError('Removal filters apply only to the deleted view')
        if kind not in KINDS:
            raise ValueError('Choose full-time or internship')
        from .board_query import listing
        result = listing(self.store,kind=kind,view=view,status=status,text=text,location=location,
            category=category,group=group,screening=screening,page=page,page_size=page_size,
            added_since=added_since,added_before=added_before,excluded_companies=excluded_companies,
            selected_roles=selected_roles,title_patterns=title_patterns,summary_only=summary_only,
            removal=removal,removed_since=removed_since)
        if not summary_only:
            result.update(rules=RULES,source_health=self.store.source_health())
        return result

    def filter_counts(self, **filters):
        # Use the exact list predicate before pagination for both employment kinds.
        filters = current(filters)
        for key in ('kind','view','page','page_size'):
            filters.pop(key, None)
        result = {}
        for kind in ('newgrad','internship'):
            listing = self._listing(kind=kind,page_size=1,summary_only=True,**filters)
            result[kind] = {'total':listing['total'], **listing['application_counts']}
        result['total'] = sum(result[k]['total'] for k in ('newgrad','internship'))
        return result

    def queue(self, kind, limit=50, cursor=None, run_id=None):
        if run_id:
            from .screening_progress import ScreeningProgress
            return ScreeningProgress(self.store).queue(run_id,kind,limit,cursor)
        if not 1<=limit<=100: raise ValueError('limit must be 1..100')
        if kind not in KINDS: raise ValueError('Choose full-time or internship')
        from .board_query import queue
        selected = queue(self.store, kind, limit + 1, cursor)
        return {'jobs':selected[:limit],'next_cursor':selected[limit-1]['id'] if len(selected)>limit else None,'rules':RULES}

    def review(self, job_id, kind, decision, reason, detail, evidence, expected_fingerprint, expected_version, key, actor='gpt-work', role_family=None, role_evidence=None, company_recommended=None, expected_company_fingerprint=None):
        if kind not in KINDS or decision not in {'keep','review','trash','restore'}:
            raise ValueError('Invalid screening decision')
        if not detail.strip() or len(detail)>2000 or len(evidence)>5:
            raise ValueError('A concise reason and at most five evidence items are required')
        if company_recommended is not None or expected_company_fingerprint is not None:
            raise ValueError('Company decisions belong to the shared company list; use set_company_preference')
        if decision=='trash':
            if reason not in REASONS or (reason=='manual' and actor!='web-owner'):
                raise ValueError('Not an authorized removal reason')
            if not evidence or any(not safe_url(e.get('url')) or not e.get('quote') or not e.get('observed_at') for e in evidence):
                raise ValueError('Removal requires a source URL, exact supporting excerpt and observation timestamp')
        role_evidence = role_evidence or []
        if role_family is not None:
            if role_family not in FAMILIES or decision not in {'keep','review'}: raise ValueError('Invalid role classification')
            if len(role_evidence)>3 or (role_family!='unknown' and not role_evidence): raise ValueError('Role classification needs official duty evidence')
            if any(not safe_url(e.get('url')) or not e.get('quote') or not e.get('observed_at') for e in role_evidence): raise ValueError('Invalid role evidence')
        elif role_evidence: raise ValueError('Role evidence requires a role family')
        payload = [job_id,kind,decision,reason,detail,evidence,expected_fingerprint,expected_version,actor]
        if role_family is not None: payload += [role_family,role_evidence]
        with self.store.connect(True) as c:
            checksum, old = self.store._idem(c,key,['screening',payload])
            if old is not None: return old
            self.store.require_current_job(c,job_id)
            app = c.execute('SELECT * FROM applications WHERE job_id=?',(job_id,)).fetchone()
            previous = c.execute('SELECT * FROM job_screening WHERE job_id=? AND kind=?',(job_id,kind)).fetchone()
            if not app or (previous['version'] if previous else 0)!=expected_version: raise ValueError('Screening version changed; reload')
            if previous and previous['state']=='trash' and decision!='restore':
                raise ValueError('Deleted tag is persistent; use an explicit restore')
            scope, scope_values = discovery_scope()
            source_rows = c.execute(f"SELECT o.payload FROM observations o JOIN search_index s USING(stream,source_id) WHERE o.job_id=? AND s.kind=? AND o.present=1 AND s.active=1 AND s.visible=1 AND {scope}",(job_id,kind,*scope_values)).fetchall()
            sources = [json.loads(r[0]) for r in source_rows]
            current_fp = fingerprint(sources)
            if decision=='restore':
                # expires_at only bounds the extension's own undo; a board restore has no deadline.
                if not previous or previous['state']!='trash': raise ValueError('Nothing to restore')
                current_fp = current_fp if sources else previous['fingerprint']
            elif not sources or current_fp!=expected_fingerprint:
                raise ValueError('Source content changed; inspect the latest job')
            if decision=='trash':
                from .application_records import can_remove_unsubmitted
                # An owner may abandon an unsubmitted draft without erasing its
                # history. Automatic screening still protects processed roles.
                if not can_remove_unsubmitted(app) or (actor!='web-owner' and (app['status']!='not_started' or app['version']!=0)):
                    raise ValueError('Processed or claimed applications are protected')
                if previous and previous['manual_keep'] and actor!='web-owner': raise ValueError('Manually kept role is protected')
                titles=' '.join(s.get('title','') for s in sources)
                if reason in {'no_sponsorship','citizenship'}:
                    from .sponsorship import restriction, title_citizenship
                    supported = restriction(sources)
                    if not supported and reason=='citizenship':
                        supported = next(((s,s['title'],'citizenship') for s in sources if title_citizenship(s.get('title',''))),None)
                    if not supported or supported[2]!=reason or not any(
                            e['quote']==supported[1] and e['url'] in {supported[0].get('source_url'),supported[0].get('apply_url')}
                            for e in evidence):
                        raise ValueError('Removal needs an explicit, uncontradicted source restriction')
                if reason=='phd':
                    from .education import restriction as education_restriction
                    supported = education_restriction(sources)
                    if not supported or not any(e['quote']==supported[1] and
                            e['url'] in {supported[0].get('source_url'),supported[0].get('apply_url')}
                            for e in evidence):
                        raise ValueError('Doctoral removal needs exact, uncontradicted title or degree evidence')
                if reason=='data_analyst' and not re.search(r'\bdata\s+analyst\b',titles,re.I): raise ValueError('Title does not identify a Data Analyst role')
                if reason=='data_science' and not re.search(r'\bdata\s+scien(?:ce|tist)\b',titles,re.I): raise ValueError('Title does not identify a Data Science role')
                if reason=='non_us_only':
                    if not non_us_only(screening_locations(sources)):
                        raise ValueError('Mixed or unresolved locations cannot prove a non-US-only role')
                    if not any(e.get('url') in {src.get('source_url'), src.get('apply_url')}
                               and any(e['quote'].strip() in loc for loc in src.get('locations', []))
                               for e in evidence for src in sources):
                        raise ValueError('Non-US removal needs an exact current source location excerpt')
                if reason=='off_target_role':
                    # Verify that the judgment cites this job's actual available
                    # material; the AI, not a keyword allowlist, judges relevance.
                    supported = any(
                        e.get('url') in {src.get('source_url'), src.get('apply_url')}
                        and e.get('quote', '').strip()
                        and any(e['quote'].strip().casefold() in str(src.get(field) or '').casefold()
                                for field in ('title', 'description'))
                        for e in evidence for src in sources)
                    if not supported:
                        raise ValueError('Non-target judgment needs an exact current title or summary excerpt and its source URL')
            state='keep' if decision=='restore' else decision
            version=expected_version+1
            now=time.time()
            owner_kept=decision=='restore' or (decision=='keep' and actor=='web-owner')
            manual_keep=1 if owner_kept else (previous['manual_keep'] if previous else 0)
            c.execute('''INSERT INTO job_screening VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(job_id,kind) DO UPDATE SET
                state=excluded.state,reason=excluded.reason,detail=excluded.detail,evidence=excluded.evidence,fingerprint=excluded.fingerprint,
                reviewed_at=excluded.reviewed_at,expires_at=excluded.expires_at,version=excluded.version,manual_keep=excluded.manual_keep''',
                (job_id,kind,state,reason,detail,json.dumps(evidence),current_fp,now,now+86400 if state=='trash' else None,version,manual_keep))
            c.execute("INSERT INTO audit(job_id,event,actor,created,payload) VALUES(?,'screening',?,?,?)",(job_id,actor,now,json.dumps(payload)))
            if decision=='restore':
                # The kept row replaces the removal; keep which rule the person overrode.
                c.execute("INSERT INTO audit(job_id,event,actor,created,payload) VALUES(?,'screening_restore',?,?,?)",
                    (job_id,actor,now,json.dumps({'kind':kind,'overridden_reason':previous['reason'],
                        'overridden_detail':previous['detail'],'deleted_at':previous['reviewed_at']})))
                # A restore brings back the posting, as the extension's undo and
                # 已投递 do: its other kind and the source aliases that resolve to
                # the same posting, which the extension reads as one job.
                for other in restore_posting(c, job_id, kind):
                    c.execute("UPDATE job_screening SET state='keep',manual_keep=1,expires_at=NULL,version=version+1 WHERE job_id=? AND kind=?",
                              (other['job_id'],other['kind']))
                    c.execute("INSERT INTO audit(job_id,event,actor,created,payload) VALUES(?,'screening_restore',?,?,?)",
                        (other['job_id'],actor,now,json.dumps({'kind':other['kind'],'overridden_reason':other['reason'],
                            'overridden_detail':other['detail'],'deleted_at':other['reviewed_at'],'restored_with':job_id})))
            if role_family is not None:
                c.execute('INSERT OR REPLACE INTO job_role_family VALUES(?,?,?,?,?,?)',(job_id,kind,role_family,current_fp,json.dumps(role_evidence),now))
            result={'job_id':job_id,'kind':kind,'state':state,'version':version,'expires_at':now+86400 if state=='trash' else None}
            c.execute('INSERT INTO idempotency VALUES(?,?,?)',(key,checksum,json.dumps(result)))
            return result

    def mark_submitted(self, job_id, version, reference='', key=None, kind=None):
        # Explicit owner attestation; clicking an Apply link is never a submission.
        if not isinstance(reference,str) or len(reference)>1000: raise ValueError('Invalid confirmation reference')
        # The board row's kind picks the default Profile the record names.
        if kind is not None and kind not in KINDS: raise ValueError('Invalid job kind')
        with self.store.connect(True) as c:
            checksum, old=self.store._idem(c,key,['owner-submitted',job_id,version,reference])
            if old is not None: return old
            self.store.require_current_job(c,job_id)
            app=c.execute('SELECT * FROM applications WHERE job_id=?',(job_id,)).fetchone()
            if not app or app['version']!=version or app['status']=='submitted': raise ValueError('Application state changed; reload')
            reviews=[dict(r) for r in c.execute("SELECT * FROM job_screening WHERE job_id=? AND state='trash'",(job_id,))]
            c.execute('INSERT OR REPLACE INTO owner_submission_undo VALUES(?,?,?,?,?)',(job_id,version+1,time.time()+86400,json.dumps(dict(app)),json.dumps(reviews)))
            evidence=[{'type':'official_success' if reference.strip() else 'owner_confirmation','reference':reference.strip() or 'Owner clicked 已投递 to confirm their completed application','observed_at':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),'reported_by':'owner'}]
            from .application_records import write_state
            write_state(c,job_id,dict(status='submitted',updated=time.time(),detail='Owner confirmed submission on the board',
                evidence=json.dumps(evidence),attempted_at=app['attempted_at'] or time.time(),confirmed_at=time.time()),version_step=1,reason='owner_confirmation')
            c.execute("UPDATE job_screening SET state='keep',manual_keep=1,expires_at=NULL,version=version+1 WHERE job_id=? AND state='trash'",(job_id,))
            c.execute("INSERT INTO audit(job_id,event,actor,created,payload) VALUES(?,'owner_submission','web-owner',?,?)",(job_id,time.time(),json.dumps(evidence)))
            from .application_records import add_manual
            add_manual(c,job_id,kind)
            result={'job_id':job_id,'status':'submitted','version':version+1}
            c.execute('INSERT INTO idempotency VALUES(?,?,?)',(key,checksum,json.dumps(result)))
            return result

    def undo_submitted(self, job_id, version, key):
        with self.store.connect(True) as c:
            checksum,old=self.store._idem(c,key,['undo-owner-submitted',job_id,version])
            if old is not None: return old
            self.store.require_current_job(c,job_id)
            snapshot=c.execute('SELECT * FROM owner_submission_undo WHERE job_id=?',(job_id,)).fetchone()
            app=c.execute('SELECT * FROM applications WHERE job_id=?',(job_id,)).fetchone()
            if not snapshot or snapshot['expires']<=time.time(): raise ValueError('撤销期限已过')
            if not app or app['status'] not in {'submitted','submitted_unconfirmed'} or app['version']!=version or snapshot['version']!=version:
                raise ValueError('投递记录已更新，请刷新；不能撤销其他操作')
            for review in json.loads(snapshot['reviews']):
                current=c.execute('SELECT * FROM job_screening WHERE job_id=? AND kind=?',(job_id,review['kind'])).fetchone()
                if not current or current['version']!=review['version']+1: raise ValueError('初筛记录已更新，请刷新')
                c.execute('''UPDATE job_screening SET state=?,reason=?,detail=?,evidence=?,fingerprint=?,reviewed_at=?,expires_at=?,version=version+1,manual_keep=? WHERE job_id=? AND kind=?''',
                    tuple(review[k] for k in ('state','reason','detail','evidence','fingerprint','reviewed_at','expires_at','manual_keep'))+(job_id,review['kind']))
            before=json.loads(snapshot['application'])
            restored=('status','detail','evidence','owner_run_id','record','progress','attempted_at','confirmed_at','submission_error','deleted')
            from .application_records import write_state
            write_state(c,job_id,{**{key:before.get(key,0 if key=='deleted' else None) for key in restored},'updated':time.time()},
                version_step=1,record_step=1,reason='owner_undo')
            c.execute('DELETE FROM owner_submission_undo WHERE job_id=?',(job_id,))
            c.execute("INSERT INTO audit(job_id,event,actor,created,payload) VALUES(?,'owner_submission_undo','web-owner',?,?)",(job_id,time.time(),json.dumps({'from_version':version,'restored_status':before['status']})))
            result={'job_id':job_id,'status':before['status'],'version':version+1}
            c.execute('INSERT INTO idempotency VALUES(?,?,?)',(key,checksum,json.dumps(result)))
            return result
