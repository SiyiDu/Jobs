import json

import httpx
import pytest

from jobs_radar import question_tree, question_types
from jobs_radar.store import Store
from test_answers import setup, field
from test_decision_answers import Provider, run


def test_parameters_are_conditional_cached_choices_without_profile(tmp_path):
    store = Store(tmp_path / 'params.sqlite')
    fields = question_types.fields_input({'fields': [
        dict(fieldId='hours', question='Can you meet the weekly minimum for the 12-week program?',
             description='We need 30 hours per week.', type='radio', options=['Yes','No'], readParameters=True),
        dict(fieldId='terms', question='Permission to contact you about this application?',
             type='select-one', options=['Decline','Okay'], readParameters=True),
        dict(fieldId='school', question='University?', type='text', readParameters=True),
        dict(fieldId='old', question='Is a minimum of 30 hours OK?', type='radio'),
    ]})
    calls = []

    def handler(request):
        body = json.loads(request.content)
        calls.append(body)
        results = []
        for q in body['questions']:
            text = q['instructions']
            if 'Which best describes' in text:
                opts = {option['value'] for option in q['choices']}
                if '30' in opts:
                    assert '12' in opts
                    choice = '30'
                elif 'terms' in opts: choice = 'terms'
                elif 'gte' in opts: choice = 'gte'
                else: choice = '1'
            else:
                choice = 'consent' if 'Permission' in text else 'school' if 'University' in text else 'weekly_hours_minimum'
            results.append(dict(type='choice', name=q['name'], choice=choice, confidence=0.65 if choice=='consent' else 0.99))
        return httpx.Response(200, json={'answers': results})

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        rows = question_tree.recognize_active(store, fields, client)
        assert rows['hours']['parameters'] == {'requiredHours':'30', 'comparison':'gte'}
        assert rows['terms'] == dict(type='application_terms', confidence=.99, parameters={'scope':'terms','affirm':'Okay'})
        assert rows['school'] == dict(type='school',confidence=.99)
        assert rows['old'] == dict(type='weekly_hours_minimum', confidence=.99)
        assert question_tree.known_active(store,fields) == rows
        assert len(calls)==2 and len(calls[1]['questions'])==4


def test_missing_or_uncertain_arguments_never_become_numeric_guesses(tmp_path, monkeypatch):
    store = Store(tmp_path / 'unsure.sqlite')
    fields = question_types.fields_input({'fields': [
        dict(fieldId=str(i),question=q,type='radio',readParameters=True)
        for i,q in enumerate(['A 12-week placement at 30 hours?', 'Weekly minimum?'])]})
    monkeypatch.setattr(question_tree, 'ask_batched', lambda *args: {
        text: ('12',.55) for text, _ in args[-1]})
    rows = question_tree._fact_choices(store, fields, {f['fieldId']:dict(type='weekly_hours_minimum',confidence=.99)
                                                      for f in fields}, object())
    assert all(row['parameters'] is None for row in rows.values())


def test_single_literal_and_uncertain_refinements(tmp_path, monkeypatch):
    store = Store(tmp_path / 'simple.sqlite')
    fields = question_types.fields_input({'fields': [
        dict(fieldId=str(i), question=q, type='radio', readParameters=True)
        for i, q in enumerate(['Over 22?', 'Is 18 the minimum?', 'Graduation month?', 'Employment sponsor?'])]})
    def choose(client, guidance, subject, items):
        assert 'candidate' in guidance and len(items) == 4
        return {text: (('gt', .96) if 'lt' in options else ('gte', .95) if 'gte' in options
                       else ('other', .99) if 'US' in options else ('month', .80)) for text, options in items}
    monkeypatch.setattr(question_tree, 'ask_batched', choose)
    def resolve():
        types = {str(i): dict(type=k, confidence=.95) for i,k in enumerate(
            [None, 'age_minimum', 'graduation_date', 'work_authorization'])}
        types['0'].update(possibleType='age_minimum', confidence=.67)
        return question_tree._fact_choices(store, fields, types, object())
    rows = resolve()
    assert rows['0']['parameters'] == {'minimum':'22', 'comparison':'gt'}
    assert rows['1']['parameters'] == {'minimum':'18', 'comparison':'gte'}
    assert 'parameters' not in rows['2']
    assert rows['3']['parameters'] is None
    assert resolve() == rows


def test_option_mapping_is_separate_and_has_its_own_cache_key(tmp_path):
    a, p = setup(tmp_path)
    f = field('first', question='When can you start?',type='select-one',
              options=[dict(value='a',label='Spring'),dict(value='b',label='Summer')])
    client = Provider({'first':dict(choice='c0',confidence=.99), 'other':dict(choice='c1', confidence=.99)})
    r = run(a,p,client,[dict(f,matchValue='2027-04-15'),field('other')])
    assert [row['value'] for row in r['answers']] == ['a','y']
    calls = {body['questions'][0]['name']:body for kind,body in client.calls if kind=='decisions'}
    assert set(json.loads(calls['first']['input'][1]['content'])) == {'today'}
    assert '2027-04-15' in calls['first']['questions'][0]['instructions']
    assert 'profile' in json.loads(calls['other']['input'][1]['content'])
    client.decisions['first']['choice']='c1'
    assert run(a,p,client,[dict(f,matchValue='2027-07-15')])['answers'][0]['value']=='b'
    with pytest.raises(ValueError):
        run(a,p,client,[dict(f,options=[],type='text',matchValue='not a choice')])


def test_multiple_fixed_answers_have_isolated_matching_and_validation(tmp_path, caplog):
    from test_simple_answers import answer
    a, p = setup(tmp_path)
    skills = field('skills', question='Skills', type='select-multiple', matchValue=['JS', 'Python'],
                   options=[dict(value='j', label='JavaScript'), dict(value='p', label='Python')])
    other = field('other', question='Other skills', type='select-multiple', options=skills['options'])
    client = Provider(rows=[answer('skills', value=['j', 'p']), answer('other', value=['p'])])
    rows = run(a, p, client, [skills, other])['answers']
    assert [r['value'] for r in rows] == [['j', 'p'], ['p']]
    calls = [json.loads(body['input']) for kind, body in client.calls if kind == 'model']
    fixed, = [data for data in calls if 'profile' not in data]
    assert set(fixed) == {'fields'} and len(fixed['fields']) == 1
    assert fixed['fields'][0]['matchValue'] == ['JS', 'Python']
    assert [f['fieldId'] for data in calls if 'profile' in data for f in data['fields']] == ['other']
    client.rows = [answer('skills', value=['j', 'j'])]
    assert run(a, p, client, [dict(skills, matchValue=['JS'])])['answers'][0]['kind'] == 'unknown'
    assert 'check=duplicate_option' in caplog.text and 'JavaScript' not in caplog.text
    for invalid in [[], 'JS', [None]]:
        with pytest.raises(ValueError):
            run(a, p, client, [dict(skills, matchValue=invalid)])
