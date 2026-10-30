import json
import pytest
from jobs_radar.answer_defaults import default_categories, filling_defaults
from jobs_radar.flexible_answers import checked, INSTRUCTIONS
from jobs_radar.profile_text import render_profile
from jobs_radar import ai_answers
from test_answers import setup, save, run, Client, mapping, field
from test_flexible_answers import proposed
from test_profile_contract import fixture
from jsonschema import Draft202012Validator
from jobs_radar.flexible_answers import schema


@pytest.mark.parametrize('category,question,labels,value', [
    ('recruitingSource', 'Please tell us how you heard about this opportunity.', ['Other', 'LinkedIn'], '1'),
    ('recruitingSource', 'Where did you find us?', ['Social Media', 'Other online source'], '0'),
    ('phoneDeviceType', 'Phone Device Type', ['Home', 'Home Cellular'], '1'),
    ('phoneDeviceType', 'Phone type', ['Main', 'Pers Mobile'], '1'),
    ('terms', 'Do you consent to sharing your information for future recruiting opportunities?', ['No', 'Yes'], '1'),
])
def test_delegated_defaults_are_answers_without_review(tmp_path, category, question, labels, value):
    a,p=setup(tmp_path); p=save(a,p,applicationData={'defaultAnswers':['terms'], 'defaultSource':'LinkedIn'})
    f=field(question=question, type='select-one', options=[{'value':str(i),'label':label} for i,label in enumerate(labels)])
    raw=proposed(value=value,basis='default',intent='preference',evidencePaths=[],defaultCategory=category)
    client=Client([mapping(route='unknown',options=[])], answers=[raw])
    row=run(a,p,client,[f])['answers'][0]
    assert row['value']==value and row['decision']=='write' and not row['needsConfirmation']
    request=json.loads(client.calls[0]['input'])
    assert category in request['defaultCategories']
    assert request['profile']['applicationData']['defaultSource']=='LinkedIn'


def test_both_engines_receive_preferences_but_disabled_terms_stays_disabled():
    profile=fixture()
    assert set(default_categories(profile))=={'phoneDeviceType','recruitingSource','historyDate'}
    text=render_profile(profile)
    for preference in filling_defaults().values(): assert preference in text
    assert 'I consent to ordinary' not in text
    profile['applicationData']={'defaultAnswers':['terms']}
    assert 'I consent to ordinary' in render_profile(profile)
    assert len(INSTRUCTIONS.splitlines())<30 and len(ai_answers.INSTRUCTIONS.splitlines())<30


@pytest.mark.parametrize('patch,code', [
    ({'value':'not-offered'},'option_value'),
    ({'value':['n']},'option_cardinality'),
    ({'evidencePaths':['missing.path']},'evidence_path'),
    ({'noteQuote':'invented statement'},'note_quote'),
    ({'basis':'suggestion','intent':'preference','evidencePaths':[]},'draft_type'),
    ({'basis':'default','defaultCategory':'terms','evidencePaths':[]},'default_category'),
])
def test_invalid_answer_checks_remain_and_report_exact_reason(patch,code):
    failures=[]
    assert checked(proposed(**patch),field(),{'jobData':[]},'p','v',{},rejections=failures) is None
    assert failures==[code]


def test_rejected_answer_has_bounded_diagnostics_without_raw_answers(tmp_path,caplog):
    a,p=setup(tmp_path)
    raw=proposed(value='SECRET-INVALID-ANSWER',evidencePaths=['skillsData'])
    result=run(a,p,Client([mapping(route='unknown',options=[])],answers=[raw]))
    assert result['answers'][0]['interruptionReason']=='answer_invalid'
    diagnostic=result['answerDiagnostics'][0]
    assert diagnostic['checks']==['option_value'] and diagnostic['engine']=='legacy'
    assert 'SECRET-INVALID-ANSWER' not in json.dumps(diagnostic)+caplog.text


def test_empty_fact_is_not_converted_to_a_default_choice():
    raw=proposed(state='needs_input',value=None,basis='unknown',evidencePaths=[])
    row=checked(raw,field(question='Have you earned the required professional certification?'),{},'p','v',{})
    assert row['value'] is None and row['needsConfirmation']


def test_generation_contract_cannot_invent_saved_provenance_or_attach_unused_quote():
    profile={'jobData':[], 'applicationData':{'defaultSource':'LinkedIn'}}
    validator=Draft202012Validator(schema([field()],profile))
    common={k:v for k,v in proposed().items() if k in
            {'fieldId','state','value','questionZh','reason','optionLabelsZh'}}
    preference=common | {'basis':'default','defaultCategory':'recruitingSource'}
    assert validator.is_valid(preference)
    assert not validator.is_valid(preference|{'noteQuote':'paraphrased owner preference'})
    assert not validator.is_valid(common | {'basis':'saved','savedResponse':'real-saved-id'})
    saved=Draft202012Validator(schema([field()],profile,['real-saved-id']))
    assert saved.is_valid(common | {'basis':'saved','savedResponse':'real-saved-id'})
    assert not saved.is_valid(common | {'basis':'saved','savedResponse':'invented-id'})
