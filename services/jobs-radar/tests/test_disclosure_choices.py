"""The classifier sees only synthetic employer text, in either recognition mode."""
import json

import httpx
import pytest

from jobs_radar import question_tree as tree
from jobs_radar.store import Store


def item(key, question, *labels):
    return dict(fieldId=key, question=question, type='radio', options=list(labels))


@pytest.mark.parametrize('two_rounds', [False, True])
def test_disclosure_meanings_are_cached_by_field_and_option_order(tmp_path, two_rounds):
    store = Store(tmp_path / 'choices.sqlite')
    tree.set_enabled(store, two_rounds)
    fields = [
        item('a', 'Could information from a past role give you an unfair advantage?', 'Yes', 'No'),
        item('b', 'Can you confirm you have no outside business interests?', 'No', 'Yes'),
        item('c', 'Which agreements still restrict you?', 'Exclusivity', 'No restrictions', 'Other agreement'),
        item('d', 'Do you have any commercial connections with a supplier?', 'Yes', 'No'),
        item('e', 'Were you ever employed by Example Systems?', 'Yes', 'No'),
        item('f', 'Are you a public official or do you need sponsorship?', 'Yes', 'No'),
        item('g', 'Tell us more', 'Yes', 'No'),
        item('h', 'Have you ever entered into a non-disclosure, non-solicit, or non-compete agreement?', 'Yes', 'No'),
        dict(item('i', 'Are you aware of any non-competes or agreements that would affect employment?', 'No', 'Yes'),
             section='Conflicts of Interest'),
    ]
    calls = []

    def respond(request):
        body = json.loads(request.content)
        calls.append(body)
        result = []
        for q in body['questions']:
            text = q['instructions']
            fid = next(f['fieldId'] for f in fields if f['question'] in text)
            confidence = .98
            if 'Judge: ' not in text:
                if fid in 'bd': confidence = .63
                choice = {'e': 'employer_history', 'g': 'other'}.get(fid, 'special_disclosure')
            elif 'Judge: Which subject' in text:
                choice = {'c':'obligations', 'f':'other', 'h':'obligations', 'i':'obligations'}.get(fid, 'conflicts')
                if fid == 'h':
                    assert any(c['value'] == 'obligations' and 'non-compete' in c['description']
                               for c in q['choices'])
            elif fid == 'e':
                choice = '5' if 'BEGINS' in text else '6' if 'ENDS' in text else '0'
            else:
                assert fid != 'i', 'plain affirmative awareness does not need a second polarity judgment'
                choice = '0' if 'Options: No | Yes' in text and fid == 'a' else '1'
                if fid == 'd': confidence = .6
            result.append(dict(type='choice', name=q['name'], choice=choice, confidence=confidence))
        return httpx.Response(200, json={'answers': result})

    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        assert tree.known_active(store, fields) is None
        got = tree.recognize_active(store, fields, client)
        assert got['a']['factChoice'] == {'declaration':'conflicts','label':'No'}
        assert got['b']['factChoice'] == {'declaration':'conflicts','label':'Yes'}
        assert got['c']['factChoice'] == {'declaration':'obligations','label':'No restrictions'}
        assert got['e']['factChoice'] == {'employer':'Example Systems','label':'Yes'}
        assert got['h']['factChoice'] == {'declaration':'obligations','label':'No'}
        assert got['i']['factChoice'] == {'declaration':'obligations','label':'No'}
        for key in 'dfg': assert 'factChoice' not in got[key]
        assert tree.known_active(store, fields) == got
        assert tree.recognize_active(store, fields, client) == got
        assert len(calls) == 2
        ordered = [dict(fields[0], options=['No','Yes'])]
        assert tree.known_active(store, ordered) is None
        assert tree.recognize_active(store, ordered, client)['a']['factChoice']['label'] == 'No'
        assert len(calls) == 4
        assert 'jobData' not in json.dumps(calls)


def test_no_guess_for_text_ambiguous_or_truncated_options():
    for labels in [[], ['One'], ['A','A'], ['','No'], list(map(str, range(41)))]:
        assert not tree._fact_questions(item('x','Question',*labels), 'special_disclosure')
    assert not tree._fact_questions(item('x','Question','Yes','No'), 'legal_detail')

    reverse = item('x', 'Are you aware of any fact proving you have no employment restrictions?', 'Yes', 'No')
    assert tree._fact_questions(reverse, 'special_disclosure')['option'][0]
