"""Exercise both provider paths with a synthetic Profile and no real requests."""
import json

import httpx
import pytest

from jobs_radar import ai_answers, decision_answers, writing_context
from jobs_radar.answers import Answers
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
        if kind == 'application_drafts':
            kind = next(route for route, model in ai_answers.WRITERS.items() if model == payload['model'])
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
    fields = [prose('why','Why are you interested in this role?',type='text'), field(), prose('city','City'),
              prose('letter','Letter of interest',documentDraft=True), prose('project','Describe a project.')]
    provider = Provider()
    result = run(a,p,provider,fields,jobUrl=JOB,jobTitle='Engineer',jobDescription='Build tools.')
    choices, facts, terra, sol = (provider.calls[k] for k in ['choices','job_answers','terra','sol'])
    for request in [choices, facts]:
        assert request['model'] == 'gpt-6-luna' and 'tools' not in request
    assert facts['reasoning'] == {'effort':'high'}
    assert 'reasoning' not in choices
    assert [f['fieldId'] for f in json.loads(facts['input'])['fields']] == ['why','city','project']
    assert terra['model']=='gpt-6.1-terra' and terra['reasoning']=={'effort':'medium'}
    assert sol['model']=='gpt-6.2-sol' and sol['reasoning']=={'effort':'medium'}
    assert terra['tools']==[{'type':'web_search'}] and terra['tool_choice']=='auto'
    assert terra['store'] is False and terra['include']==['web_search_call.action.sources']
    assert 'tools' not in sol
    assert len(terra['input'][0]['content'].splitlines()) <= 30
    data=json.loads(terra['input'][1]['content'])
    assert [f['fieldId'] for f in data['fields']]==['why','project']
    assert data['jobDescription']=='Build tools.' and 'skills Data' in data['profile']
    assert list(data) == ['profile', 'jobTitle', 'jobDescription', 'applicationTitle', 'fields']
    assert [f['fieldId'] for f in json.loads(sol['input'][1]['content'])['fields']]==['letter']
    assert [r['fieldId'] for r in result['answers']]==[f['fieldId'] for f in fields]
    why, choice, city, letter, project = result['answers']
    assert choice['value']=='y' and city['value']=='Example City'
    assert why['sourceUrls']==[SOURCE] and SOURCE not in why['value']
    assert project['value']=='I built a Python tool.' and 'sourceUrls' not in project
    for row, route in [(letter, 'sol'), (why, 'terra'), (project, 'terra')]:
        assert row['model']==ai_answers.WRITERS[route] and row['kind']=='draft' and row['source']=='suggestion'
        assert row['jobSpecific'] and row['binding']['profileId']==p['profileId']
    assert result['answerUsage']==dict(fieldCount=5,cacheHits=0,modelFields=5,modelCalls=4)
    cached=run(a,p,provider,fields,jobUrl=JOB,jobTitle='Engineer',jobDescription='Build tools.')
    assert cached['answerUsage']['cacheHits']==5 and cached['answers']==result['answers']
    other=run(a,p,Provider(),fields,jobUrl=JOB.replace('11111111','22222222'))
    assert other['answerUsage']['cacheHits']==1  # only the fact, never the job-specific choice or prose
    assert other['answerUsage']['modelCalls']==4


def test_document_only_goes_directly_to_sol_and_can_decline_an_original(tmp_path):
    a,p = setup(tmp_path)
    provider = Provider()
    fields = [prose('file','Project list',documentDraft=True), prose('original','Official certificate',documentDraft=True)]
    result = run(a,p,provider,fields)
    assert list(provider.calls)==['sol'] and result['answerUsage']['modelCalls']==1
    doc, missing = result['answers']
    assert doc['value'].startswith('Project list') and doc['source']=='suggestion'
    assert missing['kind']=='unknown' and missing['value'] is None


@pytest.mark.parametrize('fail', ['job_answers','terra','sol'])
def test_provider_failure_never_replaces_a_draft_or_loses_other_answers(tmp_path,fail):
    a,p = setup(tmp_path)
    fields=[prose('city','City'), prose('project','Describe your project.'), prose('file','Project list',documentDraft=True)]
    result=run(a,p,Provider(fail),fields)
    city, project, doc=result['answers']
    if fail=='terra':
        assert city['value']=='Example City' and doc['kind']=='draft'
        assert project['interruptionReason']=='ai_unavailable' and project['value'] is None
        assert result['answerDiagnostics'][0]['engine']=='writing'
    elif fail=='sol':
        assert city['value']=='Example City' and project['kind']=='draft'
        assert doc['interruptionReason']=='ai_unavailable'
    else:
        assert city['interruptionReason']=='ai_unavailable' and doc['kind']=='draft'
        assert project['interruptionReason']=='ai_unavailable' and project['value'] is None
    retry=run(a,p,Provider(),fields)
    assert retry['answerUsage']['cacheHits']==(1 if fail=='job_answers' else 2) and retry['answers'][1]['kind']=='draft'


def test_plain_textarea_does_not_enable_astra_or_web(tmp_path):
    a,p=setup(tmp_path)
    provider=Provider()
    run(a,p,provider,[prose('city','City')])
    assert list(provider.calls)==['job_answers']
    with pytest.raises(ValueError, match='Invalid document draft'):
        run(a,p,provider,[field() | {'documentDraft': True}])


def test_astra_override_is_single_prompt_only_and_independent_of_auto_cache(tmp_path):
    import asyncio

    class ManualProvider(Provider):
        async def post(self, url, json):
            from json import dumps

            payload = json
            self.calls[payload['model']] = payload
            kind = 'draft'
            value = None if payload['model']=='gpt-6-luna' else 'I built a Python tool.'
            rows = {'answers': keyed([answer('text', kind=kind, value=value)])}
            return httpx.Response(200, json={'status':'completed','output':[
                {'type':'message','content':[{'type':'output_text','text':dumps(rows)}]}]})

    engine, profile = setup(tmp_path)
    answers = Answers(engine.store)
    payload = {key: profile[key] for key in ('profileId','profileVersion')}
    provider = ManualProvider()
    ordinary = asyncio.run(answers.generate({**payload, 'prompt':'Describe a project.'},provider))
    model_choice = {'additionalContext': json.dumps({'writingModel':'astra'})}
    manual = asyncio.run(answers.generate({**payload, 'prompt':'Describe a project.', **model_choice},provider))
    assert ordinary['model']=='gpt-6.1-terra' and manual['model']=='gpt-6.3-astra'
    with pytest.raises(ValueError, match='single-question'):
        asyncio.run(answers.generate({**payload, 'fields':[prose('p','Describe a project.')], **model_choice},provider))


def test_every_writing_question_reads_the_whole_profile_and_posting_once():
    short = prose('one', 'In 150 characters, tell us about your SQL project.')
    long = prose('two', 'In 150–250 words, explain your motivation for R&D.')
    integrity = prose('three', 'Describe a time you demonstrated integrity.')
    leadership = prose('four', 'Tell us about your leadership experience.')
    document = {'text': 'Manual authorship disclosure must be respected.\n[field:one]\nKeep the reference to SQL.\n[field:two]\nDiscuss evaluation.\n[field:noise]\n' + 'Unrelated account fields. ' * 500,
                'title': 'An employer', 'fields': []}
    # The fact an integrity question needs shares no word with it and sits last in a long Profile.
    source = 'Project Data / 9 / description: Kept the source of each original discussion beside its summary so readers could check it.'
    profile = 'Employment Data / 1 / Description: Built SQL reports.\n' + 'Job Data / 1 / description: Maintained dashboards. ' * 200 + '\n' + source
    posting = 'A team evaluates software. ' * 500 + 'The role reports to the research lead.'
    shared = {'formDocument': document, 'job': {'jobTitle': 'Research', 'jobDescription': posting}, 'profile': profile}
    assert writing_context.complexity(short, document)=='terra'
    assert writing_context.complexity(long, document)=='sol'
    batch = writing_context.writer_input([short, long, integrity, leadership], shared)
    sent = json.dumps(batch)
    assert batch['profile'] == profile and batch['jobDescription'] == posting
    assert sent.count(source) == 1 and sent.count('The role reports to the research lead.') == 1
    # Page text stays narrowed to the form's rules and the text beside each field.
    one, two = batch['fields'][:2]
    assert 'Keep the reference to SQL.' in one['nearbyInstructions'] and 'Discuss evaluation.' in two['nearbyInstructions']
    assert 'Discuss evaluation.' not in one['nearbyInstructions']
    assert 'Manual authorship disclosure' in batch['formInstructions']
    assert sent.count('Unrelated account fields.') < 60
    assert all(set(row) - set(short) == {'nearbyInstructions', 'pastAnswers', 'relatedFormAnswers'} for row in batch['fields'])
