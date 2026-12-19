"""Read-only presentation and advancement rules for records and recruiting."""
import json
from pathlib import Path

STAGES = ('applied', 'assessment', 'phone_screen', 'screen', 'interview', 'offer',
          'accepted', 'rejected', 'withdrawn', 'offer_declined', 'archived')
TERMINAL = {'accepted', 'rejected', 'withdrawn', 'offer_declined', 'archived'}
ASSESSMENT_TYPES = {'unknown', 'automatic', 'screened', 'owner_confirmed'}
HISTORICAL_REASONS = {'older_event', 'earlier_stage', 'earlier_round', 'finished_application', 'owner_history'}
RANK = {'applied': 0, 'assessment': 1, 'screen': 1, 'phone_screen': 2,
        'interview': 3, 'offer': 4, **dict.fromkeys(TERMINAL, 5)}
STAGE_CONTRACT=json.loads(Path(__file__).with_name('application-stages.json').read_text(encoding='utf-8'))
LABELS=STAGE_CONTRACT['statuses']

def pending_reviews(c):
    return [{**(value:=json.loads(r[0])), 'label':stage_label(value['stage'],assessment_type=value.get('assessment_type','unknown'))} for r in c.execute("SELECT payload FROM application_events WHERE kind='pending' ORDER BY event_key")]


def public_state(value):
    result = {k: v for k, v in value.items() if k not in {'manual_updated_at', 'advancement_reset_at', 'advancement_reset_key'}}
    result['assessment_type'] = value.get('assessment_type', 'unknown')
    result['stage_is_advancement'] = qualifies(value['stage'], result['assessment_type'])
    return result


def qualifies(stage, assessment_type='unknown'):
    return stage in {'phone_screen','interview','offer','accepted','offer_declined'} or (
        stage=='assessment' and assessment_type in {'screened', 'owner_confirmed'})


def progress_events(c, application_id=None):
    events={}
    sql="SELECT rowid,event_key,application_id,payload FROM application_events WHERE kind='progress'"
    if application_id: sql+=' AND application_id=?'
    for row in c.execute(sql+' ORDER BY rowid', (application_id,) if application_id else ()):
        events.setdefault(row['application_id'],[]).append(row)
    return events


def display_stage(stage, advanced=False, assessment_type='unknown'):
    """Owner's compact grouping; never replace the underlying email outcome."""
    if stage in {'applied', 'received', 'screen', None}: return 'no_answer'
    if stage == 'assessment' and not qualifies(stage, assessment_type): return 'no_answer'
    if stage == 'rejected' and not advanced: return 'no_answer'
    return 'interview' if stage == 'phone_screen' else stage


def progress_summary(current, events):
    """Use the same evidence and owner correction boundary for the chart and totals."""
    reset=current.get('advancement_reset_key')
    cutoff=next((r['rowid'] for r in events if r['event_key']==reset),None)
    usable=[]
    for row in events:
        event=json.loads(row['payload'])
        if cutoff is not None and row['rowid']<cutoff: continue
        if cutoff is None and event['recorded_at']<=current.get('advancement_reset_at',0): continue
        if not event['applied'] and event.get('reason') not in HISTORICAL_REASONS: continue
        usable.append(event)
    assessment=current.get('assessment_type')
    times = [e.get('observed_at') for e in usable if qualifies(e['to'], e.get('assessment_type'))]
    if qualifies(current['stage'], assessment): times.append(current.get('observed_at'))
    advanced = bool(times)
    display=display_stage(current['stage'],advanced,assessment)
    path=[{'stage':'no_answer'}] if not advanced and display=='no_answer' else chart_path(current,usable)
    return dict(ever_advanced=advanced, first_advanced_at=min((t for t in times if t is not None), default=None),
                display_stage=display, chart_path=path, highest_stage=highest_stage(path))


def chart_path(current, usable):
    """Only recorded steps; never fill in presumed screening or interview rounds."""
    path=[]
    def append(stage,round=None,final=False,correct=False,assessment_type='unknown'):
        if stage in {'applied','screen'}: return
        if stage=='assessment' and not qualifies(stage, assessment_type): return
        item={'stage':stage}
        if stage=='interview': item.update(round=round,final=final)
        if correct:
            while path and RANK.get(path[-1]['stage'],0)>=RANK.get(stage,0): path.pop()
        if not path or path[-1]!=item: path.append(item)
    for event in sorted(usable,key=lambda e:(e['observed_at'],e['recorded_at'])):
        append(event['to'],event.get('round'),event.get('final',False),event['action']=='correct',event.get('assessment_type'))
    if not path and current.get('ended_from'):
        before=current['ended_from']; append(before['stage'],before.get('round'),before.get('final',False),assessment_type=before.get('assessment_type'))
    # A later owner correction is authoritative even if its event was backdated.
    target={'stage':current['stage']}
    if current['stage']=='interview':target.update(round=current['round'],final=current['final'])
    if target in path: path=path[:max(i for i,step in enumerate(path) if step==target)+1]
    else: append(current['stage'],current.get('round'),current.get('final',False),assessment_type=current.get('assessment_type'))
    return path or [{'stage':'no_answer'}]


def highest_stage(path):
    """One historical bucket per application; outcomes remain separate."""
    stages={step['stage'] for step in path}
    if stages & {'offer','accepted','offer_declined'}: return 'offer'
    if stages & {'phone_screen','interview'}: return 'interview'
    if 'assessment' in stages: return 'assessment'
    return 'no_answer'


def stage_label(stage, round=None, final=False, assessment_type='unknown'):
    if stage=='phone_screen':return 'HR 面试'
    if stage=='interview':return ('终面' if final else 'Interview')+(f' · 第 {round} 轮' if round else '')
    if stage=='screen':return '待核对'
    if stage=='assessment':return {'automatic':'OA · 自动发放','screened':'OA · 筛选后发放'}.get(assessment_type,'OA')
    return LABELS.get(stage,stage)


def display_fields(current, advanced):
    stage=current['stage'];display=display_stage(stage,advanced,current.get('assessment_type'))
    label=stage_label(stage,current.get('round'),current.get('final'),current.get('assessment_type'))
    if display=='no_answer':label='No Answer'+(' · OA '+('自动发放' if current.get('assessment_type')=='automatic' else '待确认') if stage=='assessment' else '')
    elif stage=='rejected' and (current.get('ended_from') or {}).get('stage')=='phone_screen':label='Screening → Rejected'
    elif current.get('ended_from'):
        before=current['ended_from'];label+=' · '+stage_label(before['stage'],before.get('round'),before.get('final'))+'后'
    options={'applied':['assessment','phone_screen','interview'],'assessment':['phone_screen','interview'],'screen':['assessment','phone_screen','interview'],
             'phone_screen':['interview','offer'],'interview':['next_interview','offer'],'offer':['accepted','offer_declined']}
    next_values=options.get(stage,[])+(['rejected','withdrawn'] if stage in options else [])
    return dict(label=label,stage_label=stage_label(stage,current.get('round'),current.get('final'),current.get('assessment_type')),next_stages={key:'下一轮面试' if key=='next_interview' else LABELS.get(key,stage_label(key)) for key in next_values})


def recorded_stage(current):
    if not current: return None
    return 'received' if current['stage']=='applied' and current['receipt_confirmed'] else current['stage']


def job_progress(c, job_id):
    row=c.execute('SELECT progress FROM applications WHERE job_id=?',(job_id,)).fetchone()
    return job_progress_value(job_id, row[0] if row else None)


def job_progress_value(job_id, value):
    if not value:return None
    current=json.loads(value)
    return dict(job_id=job_id,stage=recorded_stage(current),
        received_at=current['observed_at'],message_id=current['reference'] if current['source']=='email' else '',
        summary=current['summary'],version=current['version'])
