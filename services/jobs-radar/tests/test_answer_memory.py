import asyncio
import pytest
from jobs_radar.answer_memory import company_key
from jobs_radar.management import Management
from jobs_radar.job_match import job_key
from test_answers import setup,field,mapping,Client,run,save
URL='https://jobs.ashbyhq.com/example/first/application'
THIRD='https://jobs.ashbyhq.com/unrelated/third/application'
OTHER='https://jobs.ashbyhq.com/example/second/application'

def record(**patch):
    return dict(key='person-answer',question=field()['question'],response='Yes',origin='person',scope='company',ruleVersion=3,
                jobKey=job_key(URL),context={'jobKey':job_key(URL),'companyKey':company_key(job_key(URL)),
                'country':'US','capturedAt':'2026-10-01T00:00:00Z'}) | patch

def prepare(tmp_path,rows=None):
    a,p=setup(tmp_path);p.update(jobUrl=OTHER,jobCountry='US')
    management=Management(a.store);key='jobsResponses:'+p['profileId']
    management.write([dict(key=key,revision=0,value=rows if rows is not None else [record()])])
    return a,p,management,key

def test_person_exact_company_answer_follows_profile_but_precedes_defaults(tmp_path):
    a,p,_,_=prepare(tmp_path)
    row=run(a,p,Client())['answers'][0]
    assert row['value']=='y' and row['source']=='saved'
    p=save(a,p,employmentData={'eligibilityUS':False})
    row=run(a,p,Client())['answers'][0]
    assert row['value']=='n' and row['source']=='profile'

def test_saved_provenance_survives_browser_wire_format(tmp_path):
    from jobs_radar.answers import Answers
    a,p,_,_=prepare(tmp_path)
    response=asyncio.run(Answers(a.store,flow='legacy').generate({**p,'answerProtocol':3,'fields':[field()]},Client()))
    row=response['answers'][0]
    assert row['kind']=='answer' and row['value']=='y' and row['source']=='saved'

@pytest.mark.parametrize('patch',[{'origin':'agent'},{'origin':'legacy'},{'question':'Different question'},{'context':{}},{'response':'An option not offered'}])
def test_wrong_provenance_question_context_or_option_is_not_reused(tmp_path,patch):
    a,p,_,_=prepare(tmp_path,[record(**patch)])
    assert run(a,p,Client())['answers'][0]['value'] is None

def test_explicit_global_record_reuses_across_companies(tmp_path):
    a,p,_,_=prepare(tmp_path,[record(scope='global')]);p['jobUrl']='https://jobs.ashbyhq.com/different/role/application'
    assert run(a,p,Client())['answers'][0]['value']=='y'

def test_conflicting_person_records_stay_blank(tmp_path):
    a,p,_,_=prepare(tmp_path,[record(),record(key='second',response='No')])
    assert run(a,p,Client())['answers'][0]['value'] is None

def test_person_answer_precedes_enabled_default(tmp_path):
    f=field(question='Have you ever worked for the government?')
    a,p,_,_=prepare(tmp_path,[record(question=f['question'])]);p=save(a,p,applicationData={'defaultAnswers':['government']})
    assert run(a,p,Client([mapping(route='default.government')]),[f])['answers'][0]['value']=='y'

def test_person_answer_change_during_recognition_is_detected(tmp_path):
    a,p,m,key=prepare(tmp_path)
    def changed():m.write([dict(key=key,revision=1,value=[record(response='No')])])
    with pytest.raises(ValueError,match='已存回答已改变'):run(a,p,Client(changed=changed))

def elsewhere(**patch):
    key=job_key(THIRD)
    return record(key='elsewhere',question='A different question',jobKey=key,
                  context=record()['context']|{'jobKey':key,'companyKey':company_key(key)})|patch

def before():
    return [record(),record(key='another',question='Another question')]

SIBLING='https://jobs.ashbyhq.com/example/sibling/application'

def moved(**patch):
    # A company answer confirmed again on a sibling job: older extensions moved
    # only its captured job and kept the record's own jobKey.
    return record(context=record()['context']|{'jobKey':job_key(SIBLING),'capturedAt':'2026-10-02T00:00:00Z'})|patch

def test_company_answer_confirmed_on_a_sibling_job_is_still_reused(tmp_path):
    a,p,_,_=prepare(tmp_path,[moved()])
    row=run(a,p,Client())['answers'][0]
    assert row['value']=='y' and row['source']=='saved'

@pytest.mark.parametrize('patch',[{'scope':'job'},{'context':record()['context']|{'jobKey':job_key(THIRD)}}])
def test_disagreeing_job_keys_outside_one_company_answer_are_not_reused(tmp_path,patch):
    a,p,_,_=prepare(tmp_path,[moved()|patch])
    assert run(a,p,Client())['answers'][0]['value'] is None

# Parallel tabs save answers for other jobs while a batch is with the model.
# Regression: 7012be3 retired every such batch, leaving all its fields blank.
@pytest.mark.parametrize('after',[
    lambda: before()[::-1],
    lambda: before()+[elsewhere()],
    lambda: before()+[elsewhere(question=field()['question'],response='No')],
    lambda: before()+[record(key='job-only',scope='job',question='A different question')],
    lambda: [before()[1],moved()],
])
def test_unrelated_or_reordered_saved_answers_during_model_work_keep_the_batch(tmp_path,after):
    a,p,m,key=prepare(tmp_path,before())
    row=run(a,p,Client(changed=lambda:m.write([dict(key=key,revision=1,value=after())])))['answers'][0]
    assert row['value']=='y' and row['source']=='saved'

def test_applicable_saved_answer_added_during_model_work_retires_the_batch(tmp_path):
    a,p,m,key=prepare(tmp_path,before())
    def changed():m.write([dict(key=key,revision=1,value=before()+[record(key='new',question='A different question')])])
    with pytest.raises(ValueError,match='已存回答已改变'):run(a,p,Client(changed=changed))

def test_all_saved_answers_enter_model_context_with_scope_and_provenance(tmp_path):
    a,p,_,_=prepare(tmp_path,[record(response='Exact saved answer'),record(key='other',question='Unrelated question',response='Unrelated private answer')]);client=Client();run(a,p,client)
    assert 'Exact saved answer' in client.calls[0]['input']
    assert 'Unrelated private answer' in client.calls[0]['input']
