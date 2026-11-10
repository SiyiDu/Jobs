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
    assert data['formDocument'] == doc and data['formContext'] == old_context
    assert [f['fieldId'] for f in data['fields']] == ['survey', 'signature']


@pytest.mark.parametrize('patch', [
    {'text': 'x' * 60001}, {'fields': [{}]}, {'version': 2}, {'truncated': 'false'},
    {'fields': document()['fields'] * 2},
])
def test_invalid_document_is_rejected_before_model_request(patch):
    with pytest.raises(ValueError):
        fields_input({'fields': [field()], 'formDocument': {**document(), **patch}})


@pytest.mark.parametrize('job_specific', [False, True])
def test_simple_cache_ignores_document_but_preserves_job_scope_and_field_shape(tmp_path, job_specific):
    a, p = setup(tmp_path)
    doc = document()
    client = SimpleClient([answer(jobSpecific=job_specific)])
    job = {'jobUrl': 'https://jobs.ashbyhq.com/example/11111111-1111-1111-1111-111111111111/application', 'jobTitle': 'Engineer'}
    assert simple_run(a, p, client, formDocument=doc, **job)['answerUsage']['modelCalls'] == 1
    assert json.loads(client.calls[0]['input'])['formDocument'] == doc
    changed = copy.deepcopy(doc)
    changed['text'] += '\nLoading complete. 1 of 2 complete.'
    changed['title'] = 'Application survey - updated'
    changed['fields'][0]['fieldId'] = 'new-page-id'
    changed['fields'][0]['answer'] = 'Synthetic context only'
    for current in [changed, None]:
        result = simple_run(a, p, client, formDocument=current, **job)
        assert result['answerUsage']['cacheHits'] == 1
        assert result['answerUsage']['modelCalls'] == 0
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


def test_generic_cache_created_without_document_is_reused_with_document(tmp_path):
    a, p = setup(tmp_path)
    client = SimpleClient([answer(jobSpecific=False)])
    simple_run(a, p, client)
    result = simple_run(a, p, client, formDocument=document())
    assert result['answerUsage']['cacheHits'] == 1
    assert len(client.calls) == 1


def test_missing_and_invalid_answers_are_distinct(tmp_path):
    a, p = setup(tmp_path)
    assert simple_run(a, p, SimpleClient([]))['answers'][0]['interruptionReason'] == 'answer_missing'
    assert simple_run(a, p, SimpleClient([answer(value='invented')]))['answers'][0]['interruptionReason'] == 'answer_invalid'
