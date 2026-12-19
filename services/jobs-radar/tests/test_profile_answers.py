import pytest
from jobs_radar.profile_answers import ProfileAnswers
from jobs_radar.profiles import Profiles, ProfileConflict
from jobs_radar.saved_answers import SavedAnswers, request_context
from test_answers import setup, field


def test_owner_partial_reply_retry_correction_and_profile_isolation(tmp_path):
    a, p = setup(tmp_path)
    api = ProfileAnswers(a.store)
    pid = p['profileId']
    answer = {'question': 'Which languages can you use?', 'response': 'English and French', 'scope': 'global'}
    saved = api.record(pid, 0, [answer], 'message:fixture-1')
    assert saved['revision'] == 1 and len(saved['value']) == 1
    assert saved['value'][0]['via'] == 'owner-message'
    assert api.record(pid, 0, [answer], 'message:fixture-1') == saved
    assert ProfileAnswers(a.store).agent_read(pid)['saved_answers'] == saved
    with pytest.raises(ProfileConflict):
        api.record(pid, 0, [answer | {'response': 'Spanish'}], 'message:fixture-2')
    corrected = api.record(pid, 1, [answer | {'response': 'English', 'replaces': [saved['value'][0]['key']]}], 'message:fixture-2')
    assert len(corrected['value']) == 1 and corrected['value'][0]['response'] == 'English'
    profile = Profiles(a.store).at_version(pid, p['profileVersion'])
    other = Profiles(a.store).save(profile | {'profileName': 'Other'})
    assert api.read(other['id']) == {'value': [], 'revision': 0}
    saved_answers = SavedAnswers(a.store, pid, p['profileVersion'], request_context({}))
    assert saved_answers.candidates()[0]['response'] == 'English'
    assert saved_answers.candidates()[0]['applicable'] is True
    # Paraphrases go to the chooser, not a keyword rule.
    assert saved_answers.exact(field(question='What languages do you speak?', type='text', options=[])) is None


def test_company_answer_never_becomes_global_and_unanswered_questions_are_not_written(tmp_path):
    a, p = setup(tmp_path); api = ProfileAnswers(a.store)
    answer = {'question': 'Do you have a referral?', 'response': 'Yes', 'scope': 'company'}
    with pytest.raises(ValueError): api.record(p['profileId'], 0, [answer], 'message:1')
    saved = api.record(p['profileId'], 0, [answer], 'message:1', 'https://jobs.ashbyhq.com/one/role', 'US')
    elsewhere = SavedAnswers(a.store, p['profileId'], p['profileVersion'], request_context({'jobUrl':'https://jobs.ashbyhq.com/two/role','jobCountry':'US'}))
    assert elsewhere.candidates() == []
    assert len(saved['value']) == 1 and api.read(p['profileId']) == saved


def test_structured_correction_updates_the_source_read_by_local_rules_and_preserves_attachment(tmp_path):
    a,p=setup(tmp_path);api=ProfileAnswers(a.store);profiles=Profiles(a.store)
    before=profiles.get(p['profileId'])
    changed=api.update_facts(p['profileId'],p['profileVersion'],[{'path':'employmentData.eligibilityUS','value':False}])
    after=profiles.get(p['profileId'])
    assert after['profile']['employmentData']['eligibilityUS'] is False
    assert after['profile']['resumeData']==before['profile']['resumeData']
    assert after['last_sync']==changed['last_sync']!=before['last_sync']
    with pytest.raises(ProfileConflict):
        api.update_facts(p['profileId'],p['profileVersion'],[{'path':'employmentData.eligibilityUS','value':True}])
    with pytest.raises(ValueError):
        api.update_facts(p['profileId'],after['last_sync'],[{'path':'resumeData.fileName','value':'other.pdf'}])
    with pytest.raises(ValueError):
        api.update_facts(p['profileId'],after['last_sync'],[{'path':'employmentData.eligibilityUS','value':'false'}])
    assert profiles.get(p['profileId'])==after
