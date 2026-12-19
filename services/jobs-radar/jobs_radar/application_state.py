"""Shared posting ownership checks and versioned application state changes."""
import json
import time
import uuid
from .verified_postings import equivalent_keys

STATE_COLUMNS={'status','detail','evidence','owner_run_id','record','progress','attempted_at','confirmed_at','submission_error','deleted','updated'}


def remember_ranking(c, job_id, kind=None):
    """Keep the job's ranking from when its application first started. It is
    written once and never replaced; records made before this stay empty."""
    from .board_query import ranking_snapshot
    snapshot = ranking_snapshot(c, job_id, kind if kind in {'newgrad', 'internship'} else None)
    if snapshot is not None:
        c.execute('UPDATE applications SET ranking_snapshot=? WHERE job_id=? AND ranking_snapshot IS NULL',
                  (json.dumps(snapshot, ensure_ascii=False), job_id))


def write_state(c, job_id, changes, *, version_step=0, record_step=0, reason, kind=None):
    """Sole runtime lifecycle writer; the caller appends its event atomically.

    All callers already hold the store write transaction. An unknown or confirmed
    submission can only leave the submitted pool through the checked owner undo.
    """
    if not isinstance(changes,dict) or not changes or set(changes)-STATE_COLUMNS:
        raise ValueError('Invalid application state change')
    before=c.execute('SELECT * FROM applications WHERE job_id=?',(job_id,)).fetchone()
    if not before:raise ValueError('Unknown application')
    if before['status'] in {'submitted','submitted_unconfirmed'} and changes.get('status',before['status']) not in {'submitted','submitted_unconfirmed'} and reason!='owner_undo':
        raise ValueError('Uncertain submission cannot be automatically retried')
    if before['confirmed_at'] is not None and (changes.get('confirmed_at',before['confirmed_at']) is None or changes.get('status',before['status'])!='submitted') and reason!='owner_undo':
        raise ValueError('Confirmation cannot be downgraded')
    columns=list(changes)
    assignments=','.join(name+'=?' for name in columns)
    c.execute('UPDATE applications SET '+assignments+',version=version+?,record_version=record_version+? WHERE job_id=?',
        [*(changes[name] for name in columns),version_step,record_step,job_id])
    after=dict(c.execute('SELECT * FROM applications WHERE job_id=?',(job_id,)).fetchone())
    if before['record'] is None and before['status']=='not_started' and before['version']==0 and after['status']!='not_started':
        remember_ranking(c,job_id,kind)
    if any(before[name]!=after[name] for name in columns):
        c.execute("INSERT INTO application_events(event_key,application_id,job_id,kind,payload,created) VALUES(?,?,?,'state_change',?,?)",
            ('state:'+str(uuid.uuid4()),after['application_id'],job_id,json.dumps({'reason':reason,'before':{name:before[name] for name in columns},'after':{name:after[name] for name in columns}},ensure_ascii=False),time.time()))
    return after


def seed_progress(aid, stage='applied', source='owner'):
    return dict(application_id=aid,stage=stage,round=None,final=False,version=0,
                observed_at=None,updated_at=None,source=source,summary='',reference='',
                manual_updated_at=0,ended_from=None,receipt_confirmed=False)


def matching_applications(c, key, *, verified=True):
    keys=equivalent_keys(key, c) if verified else (key,) if key else ()
    if not keys:return []
    marks=','.join('?' for _ in keys)
    return c.execute(f'SELECT * FROM applications WHERE job_key IN ({marks}) ORDER BY CASE WHEN record IS NULL THEN 1 ELSE 0 END,updated DESC',keys).fetchall()


def receipt_application(c, job_id, key):
    """A source row is not a new owner inventory identity for the same posting."""
    matches=matching_applications(c,key)
    identities={r['application_id'] for r in matches if r['application_id']}
    if len(identities)>1:
        raise ValueError('Multiple applications share the posting identity; review required')
    owner=next((r for r in matches if r['application_id'] and r['record']),None)
    return owner if owner is not None else (
        c.execute('SELECT * FROM applications WHERE job_id=?',(job_id,)).fetchone() if job_id else None)


def manual_id(jid):return str(uuid.uuid5(uuid.NAMESPACE_URL,'jobs-board:'+jid))


def save_inventory(c, jid, aid, key, value, progress, status, now, current):
    """Create or attach the inventory record without changing an existing status."""
    if current:
        c.execute('UPDATE applications SET application_id=?,job_key=?,record=?,progress=?,record_version=record_version+1,deleted=0 WHERE job_id=?',
                  (aid,key,json.dumps(value,ensure_ascii=False),progress,jid))
    else:
        c.execute('INSERT INTO applications(job_id,status,updated,application_id,job_key,record,progress,record_version) VALUES(?,?,?,?,?,?,?,1)',
                  (jid,status,now,aid,key,json.dumps(value,ensure_ascii=False),progress))
