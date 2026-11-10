"""Shared answer fixtures and the field-input contract."""
import pytest
from jobs_radar.store import Store
from jobs_radar.profiles import Profiles
from jobs_radar.answers import Answers
from jobs_radar.field_answers import fields_input


def setup(tmp_path):
    store=Store(tmp_path/'answers.sqlite')
    profile={'profileName':'Synthetic','nameData':{},'addressData':{},'contactData':{},'jobData':[],
             'educationData':[],'languageData':[],'resumeData':{},'websiteData':{},'employmentData':{},'skillsData':['Python']}
    record=Profiles(store).save(profile)
    return Answers(store),{'profileId':record['id'],'profileVersion':record['last_sync']}


def field(fid='eligible',**patch):
    return dict(fieldId=fid,question='Are you legally authorized to work in the United States?',description='',type='radio',required=True,
                options=[dict(value='n',label='No'),dict(value='y',label='Yes')]) | patch


def save(a,p,**parts):
    profile=Profiles(a.store).at_version(p['profileId'],p['profileVersion']); profile.update(parts)
    record=Profiles(a.store).save(profile,profile_id=p['profileId'],expected_sync=p['profileVersion'])
    return {**p,'profileVersion':record['last_sync']}


def test_large_native_catalog_reaches_answering_without_losing_its_last_option():
    options = [{'value': str(i), 'label': f'Institution {i}'} for i in range(3302)]
    source = field('school', type='select-one', question='University', options=options)
    result = fields_input({'fields': [source]})['fields'][0]
    assert len(result['options']) == 3302
    assert result['options'][-1] == options[-1]
    with pytest.raises(ValueError, match='Invalid options'):
        fields_input({'fields': [source | {'options': options + options[:1699]}]})


def test_complete_description_retained_and_bounded():
    f=field(description='x'*20000)
    assert fields_input({'fields':[f]})['fields'][0]['description']==f['description']
    with pytest.raises(ValueError):fields_input({'fields':[f|{'description':'x'*20001}]})


def test_draft_sample_checks_language_placeholders_and_names():
    from jobs_radar.draft_quality import sample_issues
    f={'question':'Describe a project.'};p={'projectData':[{'name':'Demo'}],'skillsData':['Python']}
    assert sample_issues('I built Demo using Python.',f,p)==[]
    assert sample_issues('I built Demo using Rust.',f,p)
    assert sample_issues('[Insert company]',f,p)
    assert sample_issues('I like it.',{'question':'请描述一个项目'},p)
