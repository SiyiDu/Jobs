"""Exercise both provider paths with a synthetic Profile and no real requests."""
import json

import httpx
import pytest

from jobs_radar import ai_answers, decision_answers
from test_answers import field, setup
from test_decision_answers import run
from test_simple_answers import answer, keyed

SOURCE = 'https://example.org/product'
JOB = 'https://jobs.ashbyhq.com/example/11111111-1111-1111-1111-111111111111/application'


def prose(fid, question, **patch):
    return field(fid, type='textarea', options=[], question=question) | patch


class Provider:
    def __init__(self, fail=None):
        self.calls = {}
        self.fail = fail

    async def post(self, url, json):
        payload = json
        kind = 'choices' if url == decision_answers.ENDPOINT else payload['text']['format']['name']
        assert kind not in self.calls
        self.calls[kind] = payload
        if self.fail == kind:
            raise httpx.ReadTimeout('fixture')
        if kind == 'choices':
            return httpx.Response(200, json={'answers': [dict(name='eligible', choice='c1', confidence=0.98)]})
        output = []
        if kind == 'job_answers':
            rows = [answer('city', value='Example City'), answer('why', kind='draft', value=None),
                    answer('project', kind='draft', value='This intermediate value must not reach the form.')]
        else:
            output.append({'type': 'web_search_call', 'status': 'completed', 'action': {'sources': [
                {'url': SOURCE}, {'url': 'javascript:alert(1)'}]}})
            rows = [answer('why', kind='draft', value='The product fits my interests.',
                           sourceUrls=[SOURCE, SOURCE, 'https://not-retrieved.example', 'javascript:alert(1)']),
                    answer('project', kind='draft', value='I built a Python tool.', sourceUrls=[]),
                    answer('letter', kind='draft', value='Dear Hiring Team, I build tools.'),
                    answer('file', kind='draft', value='Project list\nPython tool'),
                    answer('original', kind='unknown', value=None, reason='Original required.')]
        output.append({'type': 'message', 'content': [
            {'type': 'output_text', 'text': __import__('json').dumps({'answers': keyed(rows)})}]})
        return httpx.Response(200, json={'status':'completed','output':output})


def test_mixed_batch_routes_prose_only_and_caches_by_job(tmp_path):
    a,p = setup(tmp_path)
    fields = [prose('why','Why us?',type='text'), field(), prose('city','City'),
              prose('letter','Letter of interest',documentDraft=True), prose('project','Describe a project.')]
    provider = Provider()
    result = run(a,p,provider,fields,jobUrl=JOB,jobTitle='Engineer',jobDescription='Build tools.')
    choices, facts, writer = (provider.calls[k] for k in ['choices','job_answers','application_drafts'])
    for request in [choices, facts]:
        assert request['model'] == 'gpt-6-luna' and 'tools' not in request
    assert facts['reasoning'] == {'effort':'high'}
    assert 'reasoning' not in choices
    assert [f['fieldId'] for f in json.loads(facts['input'])['fields']] == ['why','city','project']
    assert writer['model']=='gpt-6.3-astra' and writer['reasoning']=={'effort':'medium'}
    assert writer['tools']==[{'type':'web_search'}] and writer['tool_choice']=='auto'
    assert writer['store'] is False and writer['include']==['web_search_call.action.sources']
    assert len(writer['instructions'].splitlines()) <= 30
    data=json.loads(writer['input'])
    assert 'Python' in data['profile'] and data['job']['jobDescription']=='Build tools.'
    assert [f['fieldId'] for f in data['fields']]==['why','letter','project']
    assert [r['fieldId'] for r in result['answers']]==[f['fieldId'] for f in fields]
    why, choice, city, letter, project = result['answers']
    assert choice['value']=='y' and city['value']=='Example City'
    assert why['sourceUrls']==[SOURCE] and SOURCE not in why['value']
    assert project['value']=='I built a Python tool.' and 'sourceUrls' not in project
    for row in [letter, why, project]:
        assert row['model']==ai_answers.WRITER and row['kind']=='draft' and row['source']=='suggestion'
        assert row['jobSpecific'] and row['binding']['profileId']==p['profileId']
    assert result['answerUsage']==dict(fieldCount=5,cacheHits=0,modelFields=5,modelCalls=3)
    cached=run(a,p,provider,fields,jobUrl=JOB,jobTitle='Engineer',jobDescription='Build tools.')
    assert cached['answerUsage']['cacheHits']==5 and cached['answers']==result['answers']
    other=run(a,p,Provider(),fields,jobUrl=JOB.replace('11111111','22222222'))
    assert other['answerUsage']['cacheHits']==1  # only the fact, never the job-specific choice or prose
    assert other['answerUsage']['modelCalls']==3


def test_document_only_goes_directly_to_astra_and_can_decline_an_original(tmp_path):
    a,p = setup(tmp_path)
    provider = Provider()
    fields = [prose('file','Project list',documentDraft=True), prose('original','Official certificate',documentDraft=True)]
    result = run(a,p,provider,fields)
    assert list(provider.calls)==['application_drafts'] and result['answerUsage']['modelCalls']==1
    doc, missing = result['answers']
    assert doc['value'].startswith('Project list') and doc['source']=='suggestion'
    assert missing['kind']=='unknown' and missing['value'] is None


@pytest.mark.parametrize('fail', ['job_answers','application_drafts'])
def test_provider_failure_never_replaces_a_draft_or_loses_other_answers(tmp_path,fail):
    a,p = setup(tmp_path)
    fields=[prose('city','City'), prose('project','Describe your project.'), prose('file','Project list',documentDraft=True)]
    result=run(a,p,Provider(fail),fields)
    city, project, doc=result['answers']
    assert project['interruptionReason']=='ai_unavailable' and project['value'] is None
    if fail=='application_drafts':
        assert city['value']=='Example City' and doc['interruptionReason']=='ai_unavailable'
        assert result['answerDiagnostics'][0]['engine']=='writing'
    else:
        assert city['interruptionReason']=='ai_unavailable' and doc['kind']=='draft'
    retry=run(a,p,Provider(),fields)
    assert retry['answerUsage']['cacheHits']==1 and retry['answers'][1]['kind']=='draft'


def test_plain_textarea_does_not_enable_astra_or_web(tmp_path):
    a,p=setup(tmp_path)
    provider=Provider()
    run(a,p,provider,[prose('city','City')])
    assert list(provider.calls)==['job_answers']
    with pytest.raises(ValueError, match='Invalid document draft'):
        run(a,p,provider,[field() | {'documentDraft': True}])
