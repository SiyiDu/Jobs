import copy
import json
import pytest
from jobs_radar.field_answers import fields_input
from jobs_radar.web_inputs import AnswerJobRequest
from test_answers import setup, field
from test_simple_answers import run as simple_run, Client as SimpleClient, answer

pytestmark = pytest.mark.usefixtures('model_only')


def document():
    return {'version': 1, 'title': 'Application survey', 'truncated': False,
            'text': 'Shared instructions for this form.\n[field:survey]\nSelect one.\n[field:signature]\nChecking this box is equivalent to a handwritten signature.',
            'fields': [field('survey', question='Select one', answer=''),
                       field('signature', question='Signature', type='checkbox', options=[], answer='')]}


def test_document_crosses_the_http_contract_and_the_model_boundary(tmp_path):
    a, p = setup(tmp_path)
    doc = document()
    fields = [{k: v for k, v in f.items() if k != 'answer'} for f in doc['fields']]
    old_context = [{'question': 'Previously completed question', 'answer': 'Already filled'}]
    payload = AnswerJobRequest(**p, requestId="synthetic-context-test", answerProtocol=3, fields=fields, formContext=old_context, formDocument=doc).model_dump(exclude_none=True)
    simple = SimpleClient([])
    simple_run(a, p, simple, fields, formContext=payload['formContext'], formDocument=payload['formDocument'])
    data = json.loads(simple.calls[0]['input'])
    assert data['formDocument'] == {'title': doc['title'], 'text': doc['text'], 'answers': [], 'truncated': False}
    assert data['formContext'] == old_context
    assert [f['fieldId'] for f in data['fields']] == ['survey', 'signature']


def test_the_page_reaches_the_answer_models_once(tmp_path):
    a, p = setup(tmp_path)
    notice = 'Checking this box is equivalent to a handwritten signature.'
    countries = [{'value': f'c{n}', 'label': f'Country {n}'} for n in range(200)]
    asked = field('signature', question='Signature', type='checkbox', options=[], description=notice)
    doc = {'version': 1, 'title': 'Application survey', 'truncated': False,
           'text': 'Shared instructions.\n[field:country]\nCountry\n[field:signature]\n' + notice,
           'fields': [field('country', question='Country', type='select-one', options=countries, answer='Country 7'),
                      {**asked, 'answer': ''}]}
    client = SimpleClient([])
    simple_run(a, p, client, [asked], formDocument=doc)
    data = json.loads(client.calls[0]['input'])
    # The asked question keeps its help text and options in the request's own list.
    assert data['fields'] == [asked]
    # The page adds its ordered text and what is already answered, without other controls' option lists.
    assert data['formDocument']['text'] == doc['text']
    assert data['formDocument']['answers'] == [{'fieldId': 'country', 'question': 'Country', 'answer': 'Country 7'}]
    sent = client.calls[0]['input']
    assert sent.count('Country 12') == 0 and sent.count(notice) == 2
    # Fixed facts lead, then the job, then what this page changes.
    assert list(data) == ['profile', 'job', 'pastAnswers', 'formDocument', 'today', 'fields']


@pytest.mark.parametrize('patch', [
    {'text': 'x' * 60001}, {'fields': [{}]}, {'version': 2}, {'truncated': 'false'},
    {'fields': document()['fields'] * 2},
])
def test_invalid_document_is_rejected_before_model_request(patch):
    with pytest.raises(ValueError):
        fields_input({'fields': [field()], 'formDocument': {**document(), **patch}})


@pytest.mark.parametrize('job_specific', [False, True])
def test_cache_binds_form_evidence_but_tolerates_generated_ids_and_spacing(tmp_path, job_specific):
    a, p = setup(tmp_path)
    doc = document()
    client = SimpleClient([answer(jobSpecific=job_specific)])
    job = {'jobUrl': 'https://jobs.ashbyhq.com/example/11111111-1111-1111-1111-111111111111/application', 'jobTitle': 'Engineer'}
    assert simple_run(a, p, client, formDocument=doc, **job)['answerUsage']['modelCalls'] == 1
    assert json.loads(client.calls[0]['input'])['formDocument']['text'] == doc['text']
    changed = copy.deepcopy(doc)
    changed['text'] = changed['text'].replace('[field:survey]', '[field:new-page-id]').replace(' ', '  ')
    changed['fields'][0]['fieldId'] = 'new-page-id'
    result = simple_run(a, p, client, formDocument=changed, **job)
    assert result['answerUsage']['cacheHits'] == 1
    other = simple_run(a, p, client, formDocument=changed,
                       jobUrl=job['jobUrl'].replace('/example/', '/other/'), jobTitle='Engineer')
    assert other['answerUsage']['modelCalls'] == int(job_specific)
    assert other['answerUsage']['cacheHits'] == int(not job_specific)
    for altered in [field(description='A new qualification applies to this question.'),
                    field(options=[{'value': 'y', 'label': 'Yes, without restrictions'},
                                   {'value': 'n', 'label': 'No'}])]:
        result = simple_run(a, p, client, [altered], formDocument=changed, **job)
        assert result['answerUsage']['cacheHits'] == 0
        assert result['answerUsage']['modelCalls'] == 1


def test_answer_without_instructions_is_reconsidered_when_a_document_appears(tmp_path):
    a, p = setup(tmp_path)
    client = SimpleClient([answer(jobSpecific=False)])
    simple_run(a, p, client)
    result = simple_run(a, p, client, formDocument=document())
    assert result['answerUsage']['cacheHits'] == 0
    assert len(client.calls) == 2


def test_missing_and_invalid_answers_are_distinct(tmp_path):
    a, p = setup(tmp_path)
    assert simple_run(a, p, SimpleClient([]))['answers'][0]['interruptionReason'] == 'answer_missing'
    assert simple_run(a, p, SimpleClient([answer(value='invented')]))['answers'][0]['interruptionReason'] == 'answer_invalid'

@pytest.mark.parametrize('job_specific', [False, True])
def test_compensation_period_changed_only_in_the_form_instructions(tmp_path, job_specific):
    a, p = setup(tmp_path)
    f = field('pay', question='Expected compensation', type='text', options=[])
    doc = dict(version=1, title='Application', text='Enter annual amounts.\n[field:pay]',
               fields=[dict(f, answer='')], truncated=False)
    client = SimpleClient([answer('pay', value='120000', jobSpecific=job_specific)])
    def ask(d):
        return simple_run(a, p, client, [f], formDocument=d)['answers'][0]['value']
    assert ask(doc) == '120000'
    client.rows = [answer('pay', value='10000', jobSpecific=job_specific)]
    assert ask(dict(doc, text='Enter monthly amounts.\n[field:pay]')) == '10000'
    assert len(client.calls) == 2
