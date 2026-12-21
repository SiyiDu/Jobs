"""One owner application timeline, shared by mail, management UI and MCP.

Application metadata and recruiting progress share the applications row; events
are append-only and metadata edits never replace authoritative progress.
"""
import json
import time
from datetime import datetime

from . import application_records as records
from .application_state import write_state
from .application_timeline import (STAGES, TERMINAL, ASSESSMENT_TYPES, RANK, LABELS, pending_reviews, public_state, stage_label)
from .job_match import posting_key, job_index
from .profiles import ProfileConflict
from .recruiting import add_mail_context, authorized_mailbox, company_postings

def timestamp(value):
    try:
        dt = datetime.fromisoformat(value.replace('Z', '+00:00'))
        if dt.tzinfo is None: raise ValueError()
        result = dt.timestamp()
        if not 1577836800 <= result <= time.time() + 600: raise ValueError()
        return result
    except (TypeError, AttributeError, ValueError):
        raise ValueError('Use a timezone-aware observed_at timestamp')


def identity(row):
    return posting_key(row.get('jobLink')) or row.get('id') or json.dumps(
        [row.get(k) for k in ('companyName', 'jobTitle', 'date', 'profileName')])


def put(c, value):
    row=c.execute('SELECT job_id FROM applications WHERE application_id=?',(value['application_id'],)).fetchone()
    if not row:raise ValueError('Progress must belong to an existing application')
    write_state(c,row['job_id'],{'progress':json.dumps(value,ensure_ascii=False)},reason='progress')


def apply_event(c, application_id, previous, *, stage, observed_at, source, reference, summary,
                event_key, action='set', interview_round=None, is_final=None,
                allow=False, assessment_type=None):
    if stage not in STAGES: raise ValueError('Unsupported application stage')
    if action not in {'set','next_interview','correct','history'}: raise ValueError('Invalid action')
    if assessment_type is not None and (assessment_type not in ASSESSMENT_TYPES or stage!='assessment'):
        raise ValueError('Invalid assessment_type; for OA only')
    if assessment_type=='owner_confirmed' and source not in {'owner','web-owner'}:
        raise ValueError('Owner-confirmed OA requires an explicit owner decision')
    if action=='history' and (source not in {'owner','web-owner'} or stage not in {'assessment','phone_screen','interview','offer'}):
        raise ValueError('Historical progress requires an owner-confirmed recruiting stage')
    if interview_round is not None and (type(interview_round) is not int or not 1 <= interview_round <= 99):
        raise ValueError('interview_round must be 1..99, or omitted when unknown')
    if is_final is not None and type(is_final) is not bool: raise ValueError('is_final must be boolean')
    if (interview_round is not None or is_final is not None) and stage!='interview':
        raise ValueError('Round and final flag are for interviews only')
    seen = c.execute('SELECT payload FROM application_events WHERE event_key=?', (event_key,)).fetchone()
    if seen:
        event = json.loads(seen[0])
        if event['application_id']!=application_id or event['to']!=stage:
            raise ValueError('This event belongs to a different application or stage')
        return dict(duplicate=True, applied=event['applied'], progress=public_state(previous))
    if action=='next_interview':
        if stage!='interview' or previous['stage']!='interview':
            raise ValueError('Next interview requires an existing interview')
        if previous['round'] is None and interview_round is None:
            raise ValueError('Previous round is unknown; supply the confirmed round number')
        interview_round = interview_round or previous['round']+1
        if previous['round'] is not None and interview_round<=previous['round']:
            raise ValueError('Next interview must increase the round')
    if source=='email' and action=='correct': raise ValueError('Corrections require owner confirmation')
    if source!='email' and action not in {'correct','history'}:
        if previous['stage'] in TERMINAL and stage!=previous['stage']:
            raise ValueError('Use correct to reopen a finished application')
        if stage in {'accepted','offer_declined'} and previous['stage'] not in {'offer',stage}:
            raise ValueError('Record the offer first, or use an explicit correction')
    reason = 'owner_history' if action=='history' else ''
    if source=='email' and not allow:
        if observed_at <= previous['manual_updated_at']: reason='older_than_owner_update'
        elif previous['observed_at'] and observed_at < previous['observed_at']: reason='older_event'
        elif previous['stage'] in TERMINAL and stage!=previous['stage']: reason='finished_application'
        elif RANK[stage] < RANK[previous['stage']]: reason='earlier_stage'
        elif stage=='interview' and interview_round is not None and previous['round'] is not None and interview_round<previous['round']:
            reason='earlier_round'
    current = dict(previous)
    if action=='history':
        # Append missing evidence without reopening a rejection or replacing its
        # date, reference, summary, or any submission facts. Advance the CAS token.
        current.update(version=previous['version']+1, updated_at=time.time(), manual_updated_at=time.time())
        before=current.get('ended_from') or {}
        if current['stage'] in TERMINAL and RANK.get(stage,0)>RANK.get(before.get('stage'),0):
            current['ended_from']=dict(stage=stage,round=interview_round,final=is_final or False,assessment_type=assessment_type or 'unknown')
        put(c,current)
        c.execute('UPDATE applications SET version=version+1 WHERE application_id=?',(application_id,))
    if not reason:
        same_interview = stage=='interview' and previous['stage']=='interview' and action!='correct'
        round_number = interview_round if interview_round is not None else previous['round'] if same_interview else None
        final = is_final if is_final is not None else previous['final'] if same_interview and action!='next_interview' else False
        ended_from = previous['ended_from'] if stage==previous['stage'] else (
            {k:previous[k] for k in ('stage','round','final')} if stage in TERMINAL else None)
        current.update(stage=stage, round=round_number, final=final, ended_from=ended_from,
                       observed_at=observed_at, updated_at=time.time(), source=source,
                       reference=reference, summary=summary, version=previous['version']+1)
        current['assessment_type'] = (assessment_type or previous.get('assessment_type','unknown')
            if stage=='assessment' and previous['stage']=='assessment' else assessment_type or 'unknown')
        # An explicit reclassification corrects the earlier interpretation rather
        # than leaving a mistakenly classified interview counted forever.
        if action=='correct' and stage not in TERMINAL and (
            RANK[stage]<RANK[previous['stage']] or stage==previous['stage']=='assessment'):
            current['advancement_reset_at']=time.time()
            current['advancement_reset_key']=event_key
        if source in {'owner','web-owner'}: current['manual_updated_at']=time.time()
        put(c, current)
        if source in {'owner','web-owner'}:
            # Restoring a pre-submission snapshot must not erase a later owner
            # progress edit. Keep the submission undo guard stale after this edit.
            c.execute('UPDATE applications SET version=version+1 WHERE application_id=?',(application_id,))
    event = dict(application_id=application_id, **{'from':previous['stage'],'to':stage},
        round=current['round'] if not reason else interview_round, final=current['final'] if not reason else is_final or False,
        previous_round=previous['round'], observed_at=observed_at, recorded_at=time.time(),
        source=source, reference=reference, summary=summary, action=action,
        assessment_type=current.get('assessment_type','unknown') if not reason else assessment_type or 'unknown',
        applied=not bool(reason), reason=reason)
    c.execute("INSERT INTO application_events(event_key,application_id,kind,payload,created) VALUES(?,?,'progress',?,?)",
              (event_key,application_id,json.dumps(event,ensure_ascii=False),time.time()))
    return dict(duplicate=False, applied=not bool(reason), progress=public_state(current), reason=reason)


class ApplicationProgress:
    def __init__(self, store): self.store=store

    def record_pending_email(self, message_id, received_at, company, stage, summary,
                             candidate_ids=None, candidate_job_ids=None, assessment_type='unknown'):
        """Keep verified mail visible while its exact application remains unresolved."""
        if not isinstance(message_id,str) or len(message_id)<12 or any(x not in '0123456789abcdef' for x in message_id):
            raise ValueError('Use the actual Gmail message ID')
        observed=timestamp(received_at)
        if stage not in STAGES or assessment_type not in ASSESSMENT_TYPES: raise ValueError('Invalid progress')
        if not isinstance(company,str) or not 1<=len(company)<=100: raise ValueError('Invalid company')
        if not isinstance(summary,str) or not 1<=len(summary)<=300: raise ValueError('Use a brief factual summary')
        with self.store.connect(True) as c:
            candidates=[]
            for aid in candidate_ids or []:
                app=c.execute('SELECT record FROM application_ledger WHERE application_id=? AND deleted=0',(aid,)).fetchone()
                if not app or not app[0]: raise ValueError('Unknown candidate application')
                row=json.loads(app[0])
                candidates.append({'id':aid, **{k:row[k] for k in ('companyName','jobTitle','jobLink')}})
            for jid in candidate_job_ids or []:
                if not c.execute('SELECT 1 FROM jobs WHERE id=?',(jid,)).fetchone(): raise ValueError('Unknown candidate job')
            key='email:'+message_id
            payload=dict(job_id=key,message_id=message_id,received_at=observed,companyName=company,
                         stage=stage,summary=summary,assessment_type=assessment_type,
                         reason='application_match_pending',candidates=candidates,candidate_job_ids=candidate_job_ids or [])
            old=c.execute("SELECT payload FROM application_events WHERE event_key=? AND kind='pending'",('pending:'+key,)).fetchone()
            if old:
                if json.loads(old[0])!=payload: raise ValueError('Pending email already has a different review')
                return dict(duplicate=True,review=payload)
            c.execute("INSERT INTO application_events(event_key,kind,payload,created) VALUES(?,'pending',?,?)",('pending:'+key,json.dumps(payload,ensure_ascii=False),time.time()))
            return dict(duplicate=False,review=payload)

    def resolve_review(self, review_id, application_id, expected_version, idempotency_key):
        with self.store.connect(True) as c:
            checksum, duplicate = self.store._idem(c,idempotency_key,
                ['resolve-progress-review',review_id,application_id,expected_version])
            if duplicate is not None: return duplicate
            pending = c.execute("SELECT payload FROM application_events WHERE event_key=? AND kind='pending'", ('pending:'+review_id,)).fetchone()
            if not pending: raise ProfileConflict('待确认记录已处理，请刷新')
            review = json.loads(pending['payload'])
            app = c.execute('SELECT job_id,progress FROM applications WHERE application_id=? AND record IS NOT NULL AND deleted=0', (application_id,)).fetchone()
            if not app: raise ValueError('Application not found')
            current = json.loads(app['progress']) if app['progress'] else None
            if type(expected_version) is not int or not current or current['version']!=expected_version:
                raise ProfileConflict('申请进度已更新，请重新读取后操作')
            # The owner confirms the match. Normal timestamp/stage protections
            # still apply, preserving a newer owner decision as historical mail.
            mailbox = authorized_mailbox(c)
            result = apply_event(c,application_id,current,stage=review['stage'],observed_at=review['received_at'],
                source='email',reference=review['message_id'],summary=review['summary'],
                event_key='email:'+mailbox+':'+review['message_id'],assessment_type=review.get('assessment_type','unknown') if review['stage']=='assessment' else None)
            c.execute("UPDATE application_events SET kind='pending_resolved',application_id=?,job_id=? WHERE event_key=? AND kind='pending'",
                      (application_id,app['job_id'],'pending:'+review_id))
            c.execute('INSERT INTO idempotency VALUES(?,?,?)',(idempotency_key,checksum,json.dumps(result)))
            return result

    def list(self, query='', stage=None, limit=50, cursor=None, application_id=None, *, company=None, include_mail=False):
        if not isinstance(query,str) or len(query)>200 or not 1<=limit<=100: raise ValueError('Invalid search')
        if stage is not None and stage not in STAGES: raise ValueError('Invalid stage')
        if company is not None:
            if not isinstance(company, str) or not 2 <= len(company.strip()) <= 120:
                raise ValueError('Provide a company name of 2 to 120 characters')
            company = company.strip()
        with self.store.connect(read_only=True) as c:
            c.execute('BEGIN')
            rows=records.read(c, application_id=application_id)
            postings = company_postings(c, company) if company else {}
            # One cursor across personal records first, then source-only candidates.
            # Ordinary inventory queries keep their existing application ID cursors.
            result = []
            for row in sorted(rows,key=lambda r:r.get('id','')):
                if not row.get('id'): continue
                key = 'a:' + row['id'] if company else row['id']
                if cursor and key <= cursor: continue
                listing = row['job']['id'] if row.get('job') else row['job_id']
                if (company and company.casefold() not in row['companyName'].casefold()
                        and listing not in postings and row['job_id'] not in postings):
                    continue
                if query.lower() not in (row['companyName']+' '+row['jobTitle']).lower(): continue
                current=row.get('progress')
                if not current or stage and current['stage']!=stage: continue
                item={k:row[k] for k in ('id','jobTitle','jobLink','companyName','date','profileName','kind',
                                         'progress','submission','ranking_snapshot')}
                item['record_version']=row['version']
                if application_id:
                    item['history']=[{**e,'from_label':stage_label(e['from'],e.get('previous_round')),
                        'to_label':stage_label(e['to'],e.get('round'),e.get('final'),e.get('assessment_type'))} for e in row['history']]
                if company or include_mail:
                    item.update(job_id=row['job_id'], listing_id=listing)
                result.append((key, item))
                if len(result)>limit: break
            if company and not (query or stage or application_id) and len(result) <= limit:
                for jid, linked_id in sorted(postings.items()):
                    key = 'j:' + jid
                    if linked_id or (cursor and key <= cursor): continue
                    result.append((key, dict(job_id=jid, listing_id=jid)))
                    if len(result)>limit: break
            page = [item for _, item in result[:limit]]
            applications = [item for item in page if 'id' in item]
            keys = [posting_key(item['jobLink'], c) for item in applications]
            index = job_index(c, keys=keys)
            for item, job_key in zip(applications, keys):
                item['job_ids'] = sorted(index.get(job_key, ()))
            if company or include_mail:
                add_mail_context(c, page)
            response = dict(applications=applications,
                            next_cursor=result[limit-1][0] if len(result)>limit else None,
                            stages=LABELS, unresolved_matches=pending_reviews(c))
            if company:
                response['unlinked_jobs'] = [item for item in page if 'id' not in item]
            return response

    def update(self, application_id, stage, expected_version, idempotency_key, summary,
               action='set', interview_round=None, is_final=None, observed_at=None,
               source='owner', reference='', assessment_type=None):
        if source not in {'owner','web-owner','email'}: raise ValueError('Invalid source')
        if not isinstance(summary,str) or not 1<=len(summary.strip())<=300: raise ValueError('Provide a brief factual summary')
        if not isinstance(reference,str) or len(reference)>200: raise ValueError('Invalid reference')
        if source=='email' and (len(reference)<12 or any(x not in '0123456789abcdefABCDEF' for x in reference)):
            raise ValueError('Email updates require the actual Gmail message ID')
        if source=='email' and observed_at is None: raise ValueError('Email updates require the actual received timestamp')
        if action=='history' and observed_at is None: raise ValueError('Historical progress requires observed_at')
        observed=timestamp(observed_at) if observed_at else time.time()
        with self.store.connect(True) as c:
            checksum,old=self.store._idem(c,idempotency_key,['application-progress',application_id,stage,
                expected_version,summary,action,interview_round,is_final,observed_at,source,reference]+
                ([assessment_type] if assessment_type is not None else []))
            if old is not None:return old
            row=c.execute('SELECT progress FROM applications WHERE application_id=? AND record IS NOT NULL AND deleted=0',
                          (application_id,)).fetchone()
            if not row: raise ValueError('Application not found; list application states first')
            current=json.loads(row['progress'])
            event_key='email:'+authorized_mailbox(c)+':'+reference.lower() if source=='email' else 'update:'+idempotency_key
            seen=c.execute('SELECT payload FROM application_events WHERE event_key=?',(event_key,)).fetchone()
            if seen:
                event=json.loads(seen[0])
                if event['application_id']!=application_id or event['to']!=stage: raise ValueError('Message already belongs to another application or stage')
                return dict(duplicate=True,applied=event['applied'],progress=public_state(current))
            if type(expected_version) is not int or current['version']!=expected_version:
                raise ProfileConflict('申请进度已更新，请重新读取后操作')
            result=apply_event(c,application_id,current,stage=stage,observed_at=observed,source=source,reference=reference.lower() if source=='email' else reference,
                summary=summary.strip(),event_key=event_key,action=action,interview_round=interview_round,is_final=is_final,
                assessment_type=assessment_type)
            if result['applied'] and source=='email':
                for pending in pending_reviews(c):
                    if pending['message_id']==reference.lower() and any(r['id']==application_id for r in pending['candidates']):
                        c.execute("UPDATE application_events SET kind='pending_resolved' WHERE event_key=?",('pending:'+pending['job_id'],))
            c.execute('INSERT INTO idempotency VALUES(?,?,?)',(idempotency_key,checksum,json.dumps(result)))
            return result
