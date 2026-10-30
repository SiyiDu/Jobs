import json
from jobs_radar.answer_memory import AnswerMemory, request_context
from jobs_radar import answer_bindings
from jobs_radar.profile_answers import ProfileAnswers
from test_answers import setup, save, run, Client, field, mapping
from test_store import observation


def test_saved_fact_can_answer_a_paraphrase_and_complete_address_reaches_chooser(tmp_path):
    a, p = setup(tmp_path)
    p = save(a, p, addressData={'line1':'123 Example Street', 'line2':'Unit 4', 'city':'Example City','postalCode':'12345'})
    ProfileAnswers(a.store).record(p['profileId'],0,[{'question':'Is relocation acceptable?', 'response':'Yes', 'scope':'global'}],'owner-message')
    f = field(question='Are you open to moving for this position?')
    ref = next(iter(AnswerMemory(a.store,p['profileId'],[f],request_context({})).references))
    client = Client(mappings=[], answers=[{'fieldId':f['fieldId'],'state':'answer','value':'y','basis':'saved','savedResponse':ref,'reason':'沿用已确认偏好'}])
    row = run(a,p,client,[f])['answers'][0]
    assert row['source']=='saved' and row['value']=='y'
    data = json.loads(client.calls[0]['input'])
    assert data['profile']['addressData']['line1']=='123 Example Street'
    assert data['profile']['addressData']['line2']=='Unit 4'
    assert data['profile']['addressData']['postalCode']=='12345'


def test_boolean_mapping_cannot_be_a_name_and_yes_no_labels_cannot_reverse(tmp_path):
    assert answer_bindings.checked(mapping(route='nameData.preferredName',options=[])['binding'],None,field(question='Preferred first name',type='text',options=[])) is None
    assert answer_bindings.checked(mapping(options=['true','false'])['binding'],None,field()) is None
    assert answer_bindings.checked(mapping(options=['false','true'])['binding'],None,field()) is not None
    a,p=setup(tmp_path);p=save(a,p,applicationData={'defaultAnswers':['requirements']})
    row=run(a,p,Client([mapping(route='default.requirements')]),[field(question='Do you meet the minimum qualifications?')])['answers'][0]
    assert row['value'] is None


def test_explicit_new_owner_correction_wins_over_an_older_profile_without_changing_other_facts(tmp_path):
    a,p=setup(tmp_path);p=save(a,p,employmentData={'eligibilityUS':True})
    # First recognition caches the old fact's public meaning, never its value.
    assert run(a,p,Client())['answers'][0]['value']=='y'
    ProfileAnswers(a.store).record(p['profileId'],0,[{'question':field()['question'],'response':'No','scope':'global'}],'owner:correction')
    row=run(a,p,Client())['answers'][0]
    assert row['value']=='n' and row['source']=='saved'


def test_confirmed_application_is_separate_from_employment_and_ignores_other_employers(tmp_path):
    a,p=setup(tmp_path)
    url='https://jobs.ashbyhq.com/example/old-role'
    a.store.ingest('simplify:newgrad',[observation(url=url)],'test')
    with a.store.connect(True) as c:
        c.execute("UPDATE applications SET confirmed_at=100,status='submitted'")
    f=field(question='Have you applied to this company before?')
    client=Client(mappings=[],answers=[{'fieldId':f['fieldId'],'state':'answer','value':'y','basis':'profile','evidencePaths':['applicationHistory.0.previouslyApplied'],'reason':'已有网站确认的历史申请'}])
    row=run(a,p,client,[f],jobUrl='https://jobs.ashbyhq.com/example/new-role')['answers'][0]
    assert row['value']=='y' and row['source']=='history'
    data=json.loads(client.calls[0]['input'])['profile']
    assert data['jobData']==[] and len(data['applicationHistory'])==1
    other=Client(mappings=[])
    run(a,p,other,[f],jobUrl='https://jobs.ashbyhq.com/other/new-role')
    assert json.loads(other.calls[0]['input'])['profile']['applicationHistory']==[]
