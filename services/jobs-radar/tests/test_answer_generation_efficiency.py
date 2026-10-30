"""Keep answer meaning and review evidence while reducing repeated generation."""
import json
from contextlib import contextmanager

import pytest
from jsonschema import Draft202012Validator, ValidationError

from jobs_radar import flexible_answers as flexible
from jobs_radar.answer_bindings import BindingCache, binding_key
from jobs_radar.legacy_answers import generation_payload
from test_answers import Client, field, mapping, run, save, setup


def response(fid='eligible', **patch):
    return dict(fieldId=fid, state='answer', value='n', basis='profile',
                evidencePaths=['employmentData.eligibilityUS'], noteQuote='',
                questionZh='是否有美国工作许可？', reason='资料中明确没有。',
                optionLabelsZh=['否', '是']) | patch


def test_source_specific_schema_keeps_required_evidence_and_rejects_wrong_references():
    profile={'employmentData':{'eligibilityUS':False}, 'applicationData':{'defaultAnswers':['government']}}
    validator=Draft202012Validator(flexible.schema([field()],profile,{'saved-1'}))
    validator.validate(response())
    common={k:v for k,v in response().items() if k not in {'evidencePaths','noteQuote'}}
    validator.validate(common | {'basis':'saved','savedResponse':'saved-1'})
    validator.validate(common | {'basis':'default','defaultCategory':'government'})
    for bad in [common, common | {'basis':'saved','savedResponse':'invented'},
                common | {'basis':'default','defaultCategory':'invented'}]:
        with pytest.raises(ValidationError): validator.validate(bad)


def test_mixed_choices_and_free_text_keep_their_review_and_draft_contracts():
    fields=[field(),field('essay',question='Describe your project.',type='textarea',options=[])]
    profile={'employmentData':{'eligibilityUS':False},'projectData':[{'name':'Demo'}]}
    validator=Draft202012Validator(flexible.schema(fields,profile))
    validator.validate(response(answerZh=''))
    draft=dict(fieldId='essay',state='answer',value='I built Demo.',basis='suggestion',
               intent='experience',evidencePaths=['projectData.0.name'],noteQuote='',
               questionZh='请描述你的项目。',answerZh='我开发了 Demo。',reason='依据项目经历起草。',optionLabelsZh=[])
    validator.validate(draft)
    assert flexible.checked(draft,fields[1],profile,'p','v',{})['decision']=='draft'
    with pytest.raises(ValidationError): validator.validate(draft | {'intent':'fact'})
    assert flexible.checked(draft | {'fieldId':'eligible'},fields[0],profile,'p','v',{}) is None


def test_unmapped_choice_still_has_chinese_answer_and_evidence_without_answerzh(tmp_path):
    a,p=setup(tmp_path);p=save(a,p,employmentData={'eligibilityUS':False})
    raw=response()
    client=Client([mapping(route='unknown',options=[])],answers=[raw])
    row=run(a,p,client)['answers'][0]
    assert row['value']=='n' and row['answerZh']=='否'
    assert row['reason']==raw['reason'] and row['questionZh']==raw['questionZh']
    assert row['source']=='profile' and row['evidence']==[{'profilePath':'employmentData.eligibilityUS'}]
    Draft202012Validator(client.calls[0]['text']['format']['schema']).validate(
        {'answers':[raw],'mappings':client.mappings})


def test_current_computed_value_wins_over_generated_choice_translation(tmp_path):
    a,p=setup(tmp_path);p=save(a,p,employmentData={'eligibilityUS':False})
    raw=response(value='y',reason='模型给出的冲突解释。')
    row=run(a,p,Client(answers=[raw]))['answers'][0]
    assert row['value']=='n' and row['answerZh']=='否'
    assert row['reason']!='模型给出的冲突解释。'
    p=save(a,p,employmentData={'eligibilityUS':True})
    result=run(a,p)
    assert result['answers'][0]['answerZh']=='是' and result['answerUsage']['modelCalls']==0


def test_multiple_selected_values_use_only_their_corresponding_translations():
    f=field(type='select-multiple',options=[{'value':'a','label':'First'}, {'value':'b','label':'Second'}, {'value':'c','label':'Third'}])
    raw=response(value=['c','a'],optionLabelsZh=['第一项','第二项','第三项'])
    assert flexible.presentation(raw,f)['answerZh']=='第三项、第一项'
    assert 'answerZh' not in flexible.presentation(raw | {'value':['missing']},f)
    assert 'answerZh' not in flexible.presentation(raw | {'optionLabelsZh':['不完整']},f)


def test_saved_and_default_answers_still_require_matching_sources():
    f=field(question='Have you worked for the government?')
    p={'applicationData':{'defaultAnswers':['government']}}
    common={k:v for k,v in response().items() if k not in {'evidencePaths','noteQuote'}}
    for raw,saved in [(common | {'basis':'saved','savedResponse':'s'}, {'s':{'response':'No'}}),
                      (common | {'basis':'default','defaultCategory':'government'}, {})]:
        row=flexible.checked(raw,f,p,'p','v',saved)
        assert row['value']=='n' and row['source']==raw['basis'] and row['answerZh']=='否'
    assert flexible.checked(common | {'basis':'saved','savedResponse':'s'},f,p,'p','v',{}) is None
    assert flexible.checked(common | {'basis':'default','defaultCategory':'government'},f,{},'p','v',{}) is None


def test_cache_reads_binding_and_display_in_one_lookup_and_keeps_field_scope(tmp_path,monkeypatch):
    a,p=setup(tmp_path);cache=BindingCache(a.store)
    fields=[field('one'),field('two',question='Are you allowed to work in the US?')]
    cache.save_plans(fields,{'one':mapping()['binding'],'two':mapping()['binding']},{},'model',
                     {'one':{'questionZh':'第一题','optionLabelsZh':['否','是']},'two':{'questionZh':'第二题'}})
    original=a.store.connect;queries=[]
    @contextmanager
    def traced(*args,**kwargs):
        with original(*args,**kwargs) as c:
            c.set_trace_callback(queries.append)
            yield c
    monkeypatch.setattr(a.store,'connect',traced)
    plans,displays=cache.load(fields,{},'model')
    assert set(plans)=={'one','two'} and displays['one']['questionZh']=='第一题'
    assert displays['two']['questionZh']=='第二题'
    reads=[q for q in queries if q.startswith('SELECT key,binding FROM answer_bindings')]
    assert len(reads)==1
    with original(True) as c:
        c.execute('UPDATE answer_bindings SET binding=? WHERE key=?',('not json',binding_key(fields[0],{},'model')))
    plans,displays=cache.load(fields,{},'model')
    assert set(plans)=={'two'} and set(displays)=={'two'}


def test_payload_retains_mapping_and_full_profile_context():
    profile={'employmentData':{'eligibilityUS':False}}
    payload=generation_payload([field()],profile,{'formContext':[{'question':'Shared instruction','answer':''}]},[{'response':'saved'}],set())
    data=json.loads(payload['input'])
    assert data['profile']==profile and data['recordedAnswers']==[{'response':'saved'}]
    assert data['context']['formContext'][0]['question']=='Shared instruction'
    assert set(payload['text']['format']['schema']['required'])=={'answers','mappings'}
    assert payload['reasoning']=={'effort':'low'} and payload['store'] is False


def test_cached_draft_binding_is_reused_while_answer_is_generated_again(tmp_path):
    a,p=setup(tmp_path)
    f=field(question='Describe a project.',type='textarea',options=[])
    client=Client([mapping(route='draft.experience',options=[])],
                  drafts=[{'fieldId':'eligible','text':'I built a Python tool.'}])
    run(a,p,client,[f]); result=run(a,p,client,[f])
    assert result['answers'][0]['decision']=='draft' and len(client.calls)==2
    repeated=client.calls[1]
    assert set(repeated['text']['format']['schema']['properties'])=={'answers'}
    assert 'bindingDomains' not in json.loads(repeated['input'])
    assert 'profile' in json.loads(repeated['input'])


def test_mixed_cached_and_new_fields_only_request_missing_mappings():
    payload=generation_payload([field('known'),field('new')],{}, {}, {},set(),{'known':mapping()['binding']})
    properties=payload['text']['format']['schema']['properties']
    assert properties['mappings']['items']['properties']['fieldId']['enum']==['new']
    assert {fid for branch in properties['answers']['items']['anyOf']
            for fid in branch['properties']['fieldId']['enum']}=={'known','new'}
