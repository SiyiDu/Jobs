import asyncio
import json
import re
import time
from datetime import datetime, timezone, timedelta
import httpx
import pytest
from jobs_radar.answers import Answers
from jobs_radar.ai_answers import INSTRUCTIONS, checked
from jobs_radar.profile_text import render_profile
from jobs_radar.saved_answers import request_context
from jobs_radar.management import Management
from test_answers import setup, field, save
from test_answer_context import OTHER, record, before, elsewhere, moved

pytestmark = pytest.mark.usefixtures('model_only')

class Client:
    def __init__(self, rows, fail=False): self.rows,self.calls,self.fail=rows,[],fail
    async def post(self,url,json):
        self.calls.append(json)
        if self.fail: raise httpx.ReadTimeout('fixture')
        return httpx.Response(200,json={'status':'completed','output':[{'content':[{'type':'output_text','text':__import__('json').dumps({'answers':keyed(self.rows)})}]}]})

def keyed(rows):
    # The provider returns one object per requested fieldId (see schema()).
    return {r['fieldId']:{k:v for k,v in r.items() if k!='fieldId'} for r in rows}

def answer(fid='eligible', **patch):
    return dict(fieldId=fid,kind='answer',value='y',reason='Based on the profile.',jobSpecific=False,signingDate=False)|patch

def run(a,p,client=None,fields=None,**patch):
    return asyncio.run(Answers(a.store).generate({**p,'answerProtocol':3,'fields':fields or [field()],**patch},client))

def document(a,p,rows,revision=1):
    Management(a.store)
    with a.store.connect(True) as c:
        c.execute('INSERT OR REPLACE INTO management_documents VALUES(?,?,?)',('jobsResponses:'+p['profileId'],json.dumps(rows),revision))

class Saving(Client):
    """Another tab saves answers while this batch is with the model."""
    def __init__(self, rows, a, p, after):
        super().__init__(rows); self.a, self.p, self.after = a, p, after
    async def post(self,url,json):
        document(self.a,self.p,self.after(),revision=2)
        return await super().post(url,json)

def test_readable_profile_has_no_enums_and_keeps_false(tmp_path):
    from jobs_radar.profiles import Profiles
    a,p=setup(tmp_path)
    base=Profiles(a.store).at_version(p["profileId"],p["profileVersion"])
    text=render_profile({**base, 'employmentData':{'eligibilityUS':False,'identityDefaults':'cis_heterosexual'},'applicationData':{'salaryPreference':'posted_range','experienceAnswers':'related','defaultAnswers':['clearance']}})
    assert 'No' in text and 'have not held a security clearance' in text
    assert 'within the posted salary range' in text and 'credit my coursework' in text
    assert not any(v in text for v in ['posted_range','related','cis_heterosexual'])

def test_prompt_general_and_short():
    assert len(INSTRUCTIONS.splitlines())<=30
    assert not re.search(r'Lucid|Handshake|Northrop|Proofpoint|Petra|False Claims|One Badge',INSTRUCTIONS,re.I)

def test_writing_conditions_reach_draft_review_separately_from_missing_facts(tmp_path):
    a,p=setup(tmp_path)
    fields=[field('interest',type='textarea',options=[],question='What skill would you like to use here?'),
            field('date',type='textarea',options=[],question='When was your article published?')]
    doc=dict(version=1,title='Application',truncated=False,fields=fields,
             text='Write without AI assistance. Limit each response to 50 words. [field:interest] [field:date]')
    client=Client([
        answer('interest',kind='draft',value='I would like to use Python.',reason='Python is listed. Independent writing required.',jobSpecific=True),
        answer('date',kind='unknown',value=None,reason='Missing publication date.')])
    draft,missing=run(a,p,client,fields,formDocument=doc)['answers']
    route,request=client.calls
    assert route['model']=='gpt-6-luna' and request['model']=='gpt-6.1-terra'
    instructions = request['input'][0]['content']
    data=json.loads(request['input'][1]['content'])
    assert [f['fieldId'] for f in data['fields']]==['interest']
    assert 'Write without AI assistance' in data['formInstructions'] and 'Python' in data['profile']
    assert 'return a draft whenever the facts support it' in instructions
    assert 'restrictions on writing assistance as submission conditions' in instructions
    assert draft['kind']=='draft' and draft['source']=='suggestion' and 'Independent writing required' in draft['reason']
    assert missing['kind']=='unknown' and missing['value'] is None and missing['reason']=='Missing publication date.'

def test_failure_is_isolated_from_answer_and_unknown(tmp_path):
    a,p=setup(tmp_path)
    result=run(a,p,Client([answer('one'),answer('two',value='invented'),answer('three',kind='unknown',value=None,reason='Missing information.')]),[field(x) for x in ['one','two','three']])
    rows=result['answers']; assert [r['kind'] for r in rows]==['answer','unknown','unknown']
    assert all(r['reasonZh'] or r.get('reason') for r in rows) and result['answerUsage']['modelCalls']==1

def test_answer_model_has_only_form_language_output_and_rejects_translated_prose(tmp_path):
    a,p=setup(tmp_path)
    fields=[field(fid,type='text',options=[],question='How long can you relocate?') for fid in ('bad','good')]
    client=Client([answer('bad',value='长期；可按岗位需要搬迁。'),answer('good',value='Two years.')])
    bad,good=run(a,p,client,fields,answerProtocol=4,translationJob='review')['answers']
    request,=client.calls
    assert 'Chinese' not in request['instructions'] and 'Zh' not in request['instructions']
    properties=request['text']['format']['schema']['properties']['answers']['properties']['good']['properties']
    assert set(properties)=={'kind','value','reason','jobSpecific','signingDate'}
    assert bad['interruptionReason']=='answer_invalid' and bad['value'] is None
    assert good['value']=='Two years.' and good['translationJob']=='review'
    native=field('name',type='text',options=[],question='Native name')
    assert checked(answer('name',value='李明'),native,'fixture',1,set(),'2026-12-18',sources='Native name: 李明')['value']=='李明'


def test_cache_scope_profile_memory_and_job(tmp_path):
    a,p=setup(tmp_path);c=Client([answer()]); url='https://jobs.ashbyhq.com/example/11111111-1111-1111-1111-111111111111/application'
    first=run(a,p,c,jobUrl=url,jobCountry='US')
    assert first['answers'][0]['binding']['profileVersion']==p['profileVersion']
    assert run(a,p,None,jobUrl=url,jobCountry='US')['answerUsage']['modelCalls']==0
    assert run(a,p,c,jobUrl=url,jobCountry='CA')['answerUsage']['modelCalls']==1
    newer=save(a,p,employmentData={'eligibilityUS':True})
    assert run(a,newer,c,jobUrl=url,jobCountry='US')['answerUsage']['modelCalls']==1
    document(a,newer,[])
    assert run(a,newer,c,jobUrl=url,jobCountry='US')['answerUsage']['modelCalls']==0
    c=Client([answer(jobSpecific=True)]); run(a,newer,c,jobUrl=url,jobCountry='GB')
    assert run(a,newer,c,jobUrl=url.replace('11111111','22222222'),jobCountry='GB')['answerUsage']['modelCalls']==1

def test_cache_follows_the_answering_policy_text(tmp_path, monkeypatch):
    import jobs_radar.simple_answers as simple
    a,p=setup(tmp_path);c=Client([answer()]); url='https://jobs.ashbyhq.com/example/11111111-1111-1111-1111-111111111111/application'
    run(a,p,c,jobUrl=url,jobCountry='US')
    assert run(a,p,None,jobUrl=url,jobCountry='US')['answerUsage']['modelCalls']==0
    monkeypatch.setattr(simple,'POLICY',{**simple.POLICY,'answerOptions':{}})
    assert run(a,p,c,jobUrl=url,jobCountry='US')['answerUsage']['modelCalls']==1

def test_only_applicable_answers_of_each_origin_reach_the_model(tmp_path):
    a,p=setup(tmp_path)
    rows=[record(key=origin,origin=origin,response='No') for origin in ['person','agent','legacy']]
    rows.extend([{'question':field()['question'],'response':'Yes','origin':'legacy'},
                 record(key='other-job',scope='job'),
                 record(key='other-country',scope='global',context=record()['context']|{'country':'CA'})])
    document(a,p,rows)
    c=Client([answer()]);run(a,p,c,jobUrl=OTHER,jobCountry='US')
    past=json.loads(c.calls[0]['input'])['pastAnswers']
    assert sorted(r['origin'] for r in past)==['agent','legacy','person']
    assert all(r['answer']=='No' for r in past)

def test_same_type_elsewhere_requires_global_scope_for_model_context(tmp_path):
    from jobs_radar import decisions, question_types
    a,p=setup(tmp_path)
    here='https://jobs.ashbyhq.com/example/11111111-1111-1111-1111-111111111111/application'
    there='https://jobs.ashbyhq.com/elsewhere/22222222-2222-2222-2222-222222222222/application'
    asked=field('visa',question='Will you require visa sponsorship?')
    def saved(question, url, response='No'):
        context=request_context({'jobUrl':url,'jobCountry':'US'})
        return {'key':question+url,'question':question,'response':response,'origin':'person','scope':'company',
                'jobKey':context['jobKey'],'context':{**context,'capturedAt':'2026-10-01T00:00:00Z'}}
    rows=[saved('Do you prefer remote meetings?',here),                 # this company
          saved('Will you require visa sponsorship?',there),            # the same question elsewhere
          saved('Do you need an employer to sponsor your visa?',there), # the same type elsewhere
          saved('Are you a protected veteran?',there),                  # another type elsewhere
          saved('Do you like hiking?',there),                           # unrecognized elsewhere
          saved('Do you need sponsorship later?',there),                # recognized without confidence
          saved('Is sponsorship required?',there) | {'scope':'global'}]
    document(a,p,rows)
    judged={'Will you require visa sponsorship?':('sponsorship',0.97),'Do you need an employer to sponsor your visa?':('sponsorship',0.95),
            'Are you a protected veteran?':('protected_veteran',0.99),'Do you need sponsorship later?':('sponsorship',0.6),
            'Is sponsorship required?':('sponsorship',0.99)}
    with a.store.connect(True) as c:
        decisions.remember(c,question_types.JUDGMENT,question_types.POLICY,
                           {question_types.field_text({'question':q,'type':'radio','options':['No','Yes']}):v for q,v in judged.items()})
    c=Client([answer('visa',value='n')]);run(a,p,c,[asked],jobUrl=here,jobCountry='US')
    past=json.loads(c.calls[0]['input'])['pastAnswers']
    assert sorted(r['question'] for r in past)==['Do you prefer remote meetings?','Is sponsorship required?']
    # Even identical wording at another company cannot bring a company-only answer into this request.
    c=Client([answer('hobby',value='Yes')]);run(a,p,c,[field('hobby',question='Do you like hiking?',type='text',options=[])],jobUrl=here,jobCountry='US')
    assert [r['question'] for r in json.loads(c.calls[0]['input'])['pastAnswers']]==['Do you prefer remote meetings?']

def test_person_exact_after_profile_needs_no_provider_and_invalidates(tmp_path):
    a,p=setup(tmp_path);url='https://jobs.ashbyhq.com/example/11111111-1111-1111-1111-111111111111/application'
    context=request_context({'jobUrl':url,'jobCountry':'US'})
    captured=(datetime.now(timezone.utc)+timedelta(seconds=1)).isoformat()
    row={'question':field()['question'],'response':'Yes','origin':'person','options':['No','Yes'],'jobKey':context['jobKey'],'context':{**context,'capturedAt':captured},'questionZh':'是否有工作许可','answerZh':'是'}
    document(a,p,[row]);result=run(a,p,None,jobUrl=url,jobCountry='US')
    assert result['answers'][0]['value']=='y' and result['answerUsage']['modelCalls']==0
    row['context']['capturedAt']='2020-01-01T00:00:00Z';document(a,p,[row])
    c=Client([answer(value='n')]);assert run(a,p,c,jobUrl=url,jobCountry='US')['answers'][0]['value']=='n'

ASHBY='https://jobs.ashbyhq.com/example/11111111-1111-1111-1111-111111111111/application'

def person(url, captured, **patch):
    context=request_context({'jobUrl':url,'jobCountry':'US'})
    return {'key':'person-'+captured,'question':field()['question'],'response':'Yes','origin':'person','scope':'company',
            'options':['No','Yes'],'jobKey':context['jobKey'],'context':{**context,'capturedAt':captured}}|patch

def test_rename_or_resume_change_keeps_saved_answers_and_the_cache(tmp_path):
    a,p=setup(tmp_path);other=field('other',question='Do you prefer remote meetings?')
    document(a,p,[person(ASHBY,datetime.now(timezone.utc).isoformat())])
    first=run(a,p,Client([answer('other')]),[field(),other],jobUrl=ASHBY,jobCountry='US')
    assert first['answers'][0]['source']=='saved' and first['answerUsage']['modelCalls']==1
    for parts in [{'profileName':'Renamed'},{'resumeData':{'fileName':'synthetic.pdf'}}]:
        p=save(a,p,**parts)
        again=run(a,p,None,[field(),other],jobUrl=ASHBY,jobCountry='US')
        assert again['answers'][0]['source']=='saved' and 'needsConfirmation' not in again['answers'][0]
        assert again['answers'][0]['binding']['profileVersion']==p['profileVersion']
        assert again['answerUsage']=={'fieldCount':2,'cacheHits':1,'modelFields':0,'modelCalls':0}

class RelevanceClient:
    def __init__(self, expected, relevant):
        self.expected, self.relevant, self.calls = expected, relevant, []

    async def post(self, url, json):
        self.calls.append(json)
        payload = __import__('json')
        inputs = payload.loads(json['input'])
        assert json['text']['format']['name'] == 'changed_answer_fields'
        assert json['reasoning'] == {'effort':'high'}
        assert inputs['eligible']['paths'] == self.expected
        result = {'eligible':[{'path':p, 'labelZh':label} for p,label in self.relevant.items()]}
        return httpx.Response(200,json={'status':'completed','output':[{'content':[
            {'type':'output_text','text':payload.dumps(result)}]}]})


def test_a_fact_change_preselects_the_old_answer_for_protocol_4_and_asks_anew_for_3(tmp_path):
    a,p=setup(tmp_path);row=person(ASHBY,datetime.now(timezone.utc).isoformat())
    document(a,p,[row]);changed=save(a,p,employmentData={'eligibilityUS':True})
    client=RelevanceClient(['employmentData.eligibilityUS'], {'employmentData.eligibilityUS':'美国工作许可'})
    stale=run(a,changed,client,jobUrl=ASHBY,jobCountry='US',answerProtocol=4)
    assert stale['answerUsage']['modelCalls']==0 and len(client.calls)==1
    assert '美国工作许可' in stale['answers'][0]['reasonZh']
    assert stale['answers'][0]['questionZh'] == ''
    assert stale['answers'][0]['binding']['field']['question'] == field()['question']
    cached=run(a,changed,None,jobUrl=ASHBY,jobCountry='US',answerProtocol=4)
    assert cached['answers']==stale['answers'] and cached['answerUsage']['modelCalls']==0
    assert {k:stale['answers'][0][k] for k in ('kind','value','source','needsConfirmation','savedKey')}=={
        'kind':'answer','value':'y','source':'saved','needsConfirmation':True,'savedKey':row['key']}
    assert '资料' in stale['answers'][0]['reasonZh']
    asked=run(a,changed,Client([answer(value='n')]),jobUrl=ASHBY,jobCountry='US')
    assert asked['answers'][0]['value']=='n' and asked['answerUsage']['modelCalls']==1
    # The person's one confirmation refreshes the capture; the answer is direct again.
    document(a,changed,[{**row,'context':{**row['context'],'capturedAt':datetime.now(timezone.utc).isoformat()}}],revision=2)
    for protocol in (3,4):
        direct=run(a,changed,None,jobUrl=ASHBY,jobCountry='US',answerProtocol=protocol)['answers'][0]
        assert direct['value']=='y' and direct['source']=='saved' and 'needsConfirmation' not in direct

@pytest.mark.parametrize('key,value', [('phoneNumber','555-0100'), ('email','new@example.test')])
def test_unrelated_contact_changes_do_not_reconfirm_work_eligibility(tmp_path,key,value):
    a,p=setup(tmp_path)
    asked=field(question='If hired, could you legally begin employment immediately?')
    row=person(ASHBY,datetime.now(timezone.utc).isoformat(),question=asked['question'])
    document(a,p,[row]);changed=save(a,p,contactData={key:value})
    client=RelevanceClient(['contactData.'+key], {})
    reply=run(a,changed,client,[asked],jobUrl=ASHBY,jobCountry='US',answerProtocol=4)
    answer=reply['answers'][0]
    assert answer['source']=='saved' and answer['value']=='y' and 'needsConfirmation' not in answer
    assert value not in client.calls[0]['input']


def test_changed_contact_fact_reconfirms_a_saved_contact_answer(tmp_path):
    a,p=setup(tmp_path);question='Which email should we use?'
    asked=field(question=question,type='email',options=[])
    row=person(ASHBY,datetime.now(timezone.utc).isoformat(),question=question,response='old@example.test',options=[])
    document(a,p,[row]);changed=save(a,p,contactData={'email':'new@example.test'})
    client=RelevanceClient(['contactData.email'], {'contactData.email':'联系邮箱'})
    reply=run(a,changed,client,[asked],jobUrl=ASHBY,jobCountry='US',answerProtocol=4)['answers'][0]
    assert reply['needsConfirmation'] and reply['value']==row['response'] and '联系邮箱' in reply['reasonZh']


def test_reverted_change_reuses_answer_and_missing_relevance_never_guesses(tmp_path):
    a,p=setup(tmp_path);row=person(ASHBY,datetime.now(timezone.utc).isoformat())
    document(a,p,[row]);changed=save(a,p,applicationData={'visaStatus':'F-1'})
    broken=run(a,changed,Client([],fail=True),jobUrl=ASHBY,jobCountry='US',answerProtocol=4)['answers'][0]
    assert broken['kind']=='unknown' and broken['interruptionReason']=='ai_unavailable'
    restored=save(a,changed,applicationData={})
    reply=run(a,restored,None,jobUrl=ASHBY,jobCountry='US',answerProtocol=4)['answers'][0]
    assert reply['source']=='saved' and 'needsConfirmation' not in reply


def test_a_free_text_prompt_asks_anew_instead_of_preselecting_a_stale_answer(tmp_path):
    a,p=setup(tmp_path);question='Why do you want this role?'
    row={k:v for k,v in person(ASHBY,datetime.now(timezone.utc).isoformat(),question=question,response='Saved text').items() if k!='options'}
    document(a,p,[row])
    prompt=lambda bound,client: asyncio.run(Answers(a.store).generate(
        {**bound,'answerProtocol':4,'prompt':question,'jobUrl':ASHBY,'jobCountry':'US'},client))
    assert prompt(p,None)['text']=='Saved text'
    changed=save(a,p,employmentData={'eligibilityUS':True});c=Client([answer('text',kind='draft',value='New draft')])
    assert prompt(changed,c)['text']=='New draft' and len(c.calls)==2

def test_the_most_specific_scope_wins_then_the_newest(tmp_path):
    from test_answer_context import THIRD
    a,p=setup(tmp_path);now=datetime.now(timezone.utc)
    at=lambda seconds: (now+timedelta(seconds=seconds)).isoformat()
    company=person(ASHBY,at(1),response='No')
    newer_global=person(ASHBY,at(2),scope='global')
    document(a,p,[company,newer_global])
    sibling=ASHBY.replace('11111111','22222222')
    assert run(a,p,None,jobUrl=sibling,jobCountry='US')['answers'][0]['value']=='n'
    assert run(a,p,None,jobUrl=THIRD,jobCountry='US')['answers'][0]['value']=='y'
    document(a,p,[company,newer_global,person(sibling,at(0),scope='job',key='job-exception')],revision=2)
    assert run(a,p,None,jobUrl=sibling,jobCountry='US')['answers'][0]['value']=='y'

def test_exact_dates_do_not_use_answer_capture_timestamp(tmp_path):
    a,p=setup(tmp_path);f=field(type='date',options=[],question='Availability date')
    document(a,p,[{'question':'Availability date','response':'May 2027','context':{'capturedAt':'2027-05-21T12:00:00Z'}}])
    assert run(a,p,Client([answer(value='2027-05-21')]),[f])['answers'][0]['kind']=='unknown'
    row=checked(answer(value='2027-05-21',signingDate=True),f,p['profileId'],p['profileVersion'],set(),'2027-05-21')
    assert row['kind']=='answer'

def test_provider_failure_distinct_from_missing_profile(tmp_path):
    a,p=setup(tmp_path);row=run(a,p,Client([],fail=True))['answers'][0]
    assert row['kind']=='unknown' and row['interruptionReason']=='ai_unavailable'

def test_hourly_volume_does_not_block_answers(tmp_path):
    a,p=setup(tmp_path)
    # A database from before the request log was retired still holds its rows.
    with a.store.connect(True) as c:
        c.execute('CREATE TABLE IF NOT EXISTS answer_requests(id TEXT PRIMARY KEY,created REAL,state TEXT)')
        c.executemany('INSERT INTO answer_requests VALUES(?,?,?)', [(str(i),time.time(),'started') for i in range(60)])
    client=Client([answer()]);result=run(a,p,client)
    assert result['answers'][0]['value']=='y' and result['answers'][0]['kind']=='answer'
    assert len(client.calls)==1 and result['answerUsage']['modelCalls']==1


def test_applicable_saved_answers_retire_inflight_answers_without_keyword_guessing(tmp_path):
    a,p=setup(tmp_path);p.update(jobUrl=OTHER,jobCountry='US');document(a,p,before())
    after=lambda: before()+[record(key='new',question='Favorite office snack',response='Fruit')]
    result=run(a,p,Saving([answer('one'),answer('two')],a,p,after),[field('one'),field('two')])
    assert all(row['kind']=='unknown' and row['interruptionReason']=='saved_answer_changed' for row in result['answers'])


def test_each_saved_revision_is_prepared_once_per_batch(tmp_path, monkeypatch):
    from jobs_radar import saved_answers
    a,p=setup(tmp_path); p.update(jobUrl=OTHER,jobCountry='US'); document(a,p,before())
    fields=[field(str(i),question=f'Synthetic question {i}') for i in range(10)]
    client=Saving([answer(f['fieldId']) for f in fields],a,p,lambda: before()+[elsewhere()])
    calls, prepare = [], saved_answers.applicable_content
    def counted(records):
        with pytest.raises(RuntimeError): asyncio.get_running_loop()
        calls.append(len(records))
        return prepare(records)
    monkeypatch.setattr(saved_answers,'applicable_content',counted)
    assert run(a,p,client,fields)['answerUsage']['modelFields']==10
    assert calls==[2,3]
    assert run(a,p,None,fields)['answerUsage']['cacheHits']==10
    assert calls==[2,3,3]


# Parallel tabs save answers for other jobs while a batch is with the model.
# Regression: every such batch was interrupted and missed its cache.
@pytest.mark.parametrize('after',[
    lambda: before()[::-1],
    lambda: before()+[elsewhere()],
    lambda: before()+[elsewhere(question=field()['question'],response='No')],
    lambda: before()+[record(key='job-only',scope='job',question='A different question')],
    lambda: [before()[1],moved()],
])
def test_unrelated_reordered_or_reconfirmed_saved_answers_keep_the_batch_and_cache(tmp_path,after):
    a,p=setup(tmp_path);p.update(jobUrl=OTHER,jobCountry='US');document(a,p,before())
    row=run(a,p,Saving([answer()],a,p,after))['answers'][0]
    assert row['kind']=='answer' and row['value']=='y'
    document(a,p,after()+[elsewhere(key='later')],revision=3)
    assert run(a,p,None)['answerUsage']['modelCalls']==0


def test_renewing_a_stale_answer_retires_the_batch_of_its_scope(tmp_path):
    # The model sees whether each answer is newer than the Profile's answer
    # content, so a renewal of a stale answer is a change for its scope.
    a,p=setup(tmp_path);p.update(jobUrl=OTHER,jobCountry='US');document(a,p,before())
    now=datetime.now(timezone.utc).isoformat()
    renewed=lambda: [record(context={**record()['context'],'capturedAt':now}),before()[1]]
    fields=[field('one'),field('two',question='Do you prefer remote meetings?')]
    rows=run(a,p,Saving([answer('one'),answer('two')],a,p,renewed),fields)['answers']
    assert all(row['kind']=='unknown' and row['interruptionReason']=='saved_answer_changed' for row in rows)


def test_changed_saved_context_invalidates_the_batch_that_read_it(tmp_path):
    a,p=setup(tmp_path)
    class Updating(Client):
        async def post(self,url,json):
            document(a,p,[record(response='No')])
            return await super().post(url,json)
    p.update(jobUrl=OTHER,jobCountry='US')
    fields=[field('one'),field('two',question='Do you prefer remote meetings?')]
    rows=run(a,p,Updating([answer('one'),answer('two')]),fields)['answers']
    assert rows[0]['kind']=='unknown' and rows[0]['interruptionReason']=='saved_answer_changed'
    assert rows[1]['kind']=='unknown' and rows[1]['interruptionReason']=='saved_answer_changed'


def test_option_ids_can_change_without_missing_the_cache(tmp_path):
    a,p=setup(tmp_path);run(a,p,Client([answer()]))
    fresh=field(options=[{'label':'No','value':'fresh-n'},{'label':'Yes','value':'fresh-y'}])
    row=run(a,p,None,[fresh])['answers'][0]
    assert row['value']=='fresh-y' and row['binding']['field']==fresh


def test_cached_choice_labels_must_remain_unambiguous(tmp_path):
    a,p=setup(tmp_path);run(a,p,Client([answer()]))
    repeated=field(options=[{'label':'No','value':'n'},{'label':'Yes','value':'y1'},{'label':'Yes','value':'y2'}])
    response=run(a,p,Client([answer(value='y1')]),[repeated])
    assert response['answerUsage']['modelCalls']==1
    # Ambiguous label mappings are not cached for a later page's identifiers.
    assert run(a,p,Client([answer(value='y2')]),[repeated])['answerUsage']['modelCalls']==1


def test_job_cache_ignores_timezone_within_one_local_day_but_retains_other_context(tmp_path):
    a,p=setup(tmp_path);c=Client([answer(jobSpecific=True)])
    run(a,p,c,additionalContext=json.dumps({'currentLocalDate':'2026-10-11','timeZone':'America/Los_Angeles','company':'Example'}))
    response=run(a,p,None,additionalContext=json.dumps({'currentLocalDate':'2026-10-11','timeZone':'UTC','company':'Example'}))
    assert response['answerUsage']['cacheHits']==1
    response=run(a,p,c,additionalContext=json.dumps({'currentLocalDate':'2026-10-11','company':'Another'}))
    assert response['answerUsage']['modelCalls']==1


def test_saved_text_is_checked_before_direct_reuse(tmp_path):
    a,p=setup(tmp_path);url='https://jobs.ashbyhq.com/example/11111111-1111-1111-1111-111111111111/application'
    f=field(type='text',options=[],question='Expected compensation')
    context=request_context({'jobUrl':url,'jobCountry':'US'})
    document(a,p,[{'question':f['question'],'response':'posted_range','origin':'person','jobKey':context['jobKey'],'context':{**context,'capturedAt':(datetime.now(timezone.utc)+timedelta(seconds=1)).isoformat()}}])
    response=run(a,p,Client([answer(value='Within the posted salary range')]),[f],jobUrl=url,jobCountry='US')
    assert response['answerUsage']['modelCalls']==1
    assert response['answers'][0]['value']=='Within the posted salary range'


def test_provider_schema_constrains_each_control_before_generation():
    from jsonschema import Draft202012Validator
    from jobs_radar.ai_answers import schema
    fields = [field('month',type='month',options=[]),field('query',type='search-choice',options=[]),field('toggle',type='checkbox',options=[])]
    validator = Draft202012Validator(schema(fields))
    def valid(row): return not list(validator.iter_errors({'answers':{**keyed([answer(f['fieldId'],kind='unknown',value=None) for f in fields]), **keyed([row])}}))
    assert valid(answer('month',value='2025-10'))
    assert not valid(answer('month',value='10/2025'))
    assert not valid(answer('query',value=['Python','Java']))
    assert valid(answer('query',value='Python'))
    assert valid(answer('toggle',value=False))
    assert not valid(answer('toggle',value='No'))
    assert all(valid(answer(f['fieldId'],kind='unknown',value=None)) for f in fields)


def test_provider_schema_requires_every_requested_field():
    from jsonschema import Draft202012Validator
    from jobs_radar.ai_answers import schema
    fields=[field(x) for x in ['one','two']]
    validator=Draft202012Validator(schema(fields))
    keyed_rows=lambda *ids: {'answers':keyed([answer(x) for x in ids])}
    assert not list(validator.iter_errors(keyed_rows('one','two')))
    assert list(validator.iter_errors(keyed_rows('one')))
    assert list(validator.iter_errors(keyed_rows('one','two','three')))


def test_a_field_missing_from_the_reply_reports_missing_without_another_call(tmp_path):
    a,p=setup(tmp_path)
    client=Client([answer('one')])
    rows=run(a,p,client,[field(x) for x in ['one','two']])['answers']
    assert len(client.calls)==1 and rows[0]['kind']=='answer' and rows[1]['interruptionReason']=='answer_missing'


@pytest.mark.parametrize('change', ['description','section'])
def test_same_caption_only_reuses_a_person_answer_for_the_same_requirement(tmp_path, change):
    a,p=setup(tmp_path)
    qualifiers={'description':'One day per month','section':'Location'}
    row=record(question='Can you meet the requirement?', options=['No','Yes'], **qualifiers)
    row['context']={**row['context'], 'capturedAt':datetime.now(timezone.utc).isoformat()}
    document(a,p,[row])
    base=field(question=row['question'],**qualifiers)
    exact=run(a,p,Client([answer()]),fields=[base],jobUrl=OTHER,jobCountry='US',answerProtocol=4)
    assert exact['answers'][0]['source']=='saved'
    client=Client([answer(value='n')])
    changed=run(a,p,client,fields=[{**base, change:'Different requirement'}],jobUrl=OTHER,jobCountry='US',answerProtocol=4)
    assert changed['answers'][0]['source']!='saved' and client.calls
    assert json.loads(client.calls[0]['input'])['pastAnswers'][0][change]==qualifiers[change]


def test_both_answer_paths_receive_confirmed_employer_history(tmp_path,monkeypatch):
    from jobs_radar import ai_answers,decision_answers,answer_application_history
    a,p=setup(tmp_path)
    facts=[{'confirmedAt':123,'previouslyApplied':True}]
    monkeypatch.setattr(answer_application_history,'read',lambda store,ctx:facts)
    monkeypatch.setattr(decision_answers,'eligible',lambda f:f['type']=='radio')
    seen=[]
    async def decide(client,model,fields,data):
        seen.append(('choice',data['job']['applicationHistory']))
        return {}
    async def generate(client,model,fields,data):
        seen.append(('text',data['job']['applicationHistory']))
        return {}
    monkeypatch.setattr(decision_answers,'decide',decide)
    monkeypatch.setattr(ai_answers,'generate',generate)
    run(a,p,Client([]),fields=[field(),field(fid='text',type='text',options=[])],jobUrl=OTHER)
    assert sorted(seen)==[('choice',facts),('text',facts)]
