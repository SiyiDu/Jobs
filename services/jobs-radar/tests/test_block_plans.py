"""Existing rows of a repeated section matched to the Profile's records."""
import asyncio

import httpx
import pytest

from jobs_radar import block_plans, decision_answers
from jobs_radar.answers import Answers
from test_answers import setup, save
from test_entry_answers import PROFILE


class Provider:
    def __init__(self, *replies, status=200):
        self.replies, self.status, self.calls = list(replies), status, []

    async def post(self, url, json):
        assert url == decision_answers.ENDPOINT
        self.calls.append(json)
        if self.status != 200: return httpx.Response(self.status, json={'error': {'code': 'server_error'}})
        reply = self.replies.pop(0)
        return httpx.Response(200, json={'answers': [{'name': q['name'], 'type': 'choice', **reply[q['name']]} for q in json['questions']]})


def run(a, p, client, rows, name='educationData'):
    return asyncio.run(Answers(a.store).generate(dict(**p, answerProtocol=3, recordList=name, rows=rows), client))


def start(tmp_path):
    a, p = setup(tmp_path)
    return a, save(a, p, **PROFILE)


def test_rows_are_matched_to_records_and_existing_values_are_compared_field_by_field(tmp_path):
    a, p = start(tmp_path)
    rows = [{'rowId': 'row-1', 'values': {'school': 'Example Institute', 'degree': 'M.S.', 'gpa': '2.1'}},
            {'rowId': 'row-2', 'values': {'school': 'example state university', 'fieldOfStudy': 'Physics', 'classStanding': 'Senior'}},
            {'rowId': 'row-3', 'values': {'school': 'Some Other College'}},
            {'rowId': 'row-4', 'values': {'school': 'Example'}}]
    client = Provider({'row-1': {'choice': 'r1', 'confidence': 0.97}, 'row-2': {'choice': 'r0', 'confidence': 0.99},
                       'row-3': {'choice': 'none', 'confidence': 0.95}, 'row-4': {'choice': 'r0', 'confidence': 0.5}},
                      {'v0': {'choice': 'same', 'confidence': 0.96}})
    result = run(a, p, client, rows)
    planned = {row['rowId']: row for row in result['rows']}
    assert planned['row-1'] == {'rowId': 'row-1', 'state': 'match', 'record': 1,
                                'fields': {'school': 'same', 'degree': 'same', 'gpa': 'unrecorded'}}
    # Equal text is the same by code; only the differing value was asked about.
    assert planned['row-2']['record'] == 0 and planned['row-2']['fields'] == {
        'school': 'same', 'fieldOfStudy': 'same', 'classStanding': 'unrecorded'}
    assert planned['row-3'] == {'rowId': 'row-3', 'state': 'none', 'fields': {}}
    assert planned['row-4'] == {'rowId': 'row-4', 'state': 'unsure', 'fields': {}}
    assert result['records'] == 2 and result['answerUsage'] == {'modelCalls': 2}
    first, second = client.calls
    assert [choice['value'] for choice in first['questions'][0]['choices']] == ['r0', 'r1', 'none']
    assert 'Education 2 (Master of Science, Example Institute)' in first['questions'][0]['choices'][1]['description']
    assert [q['instructions'] for q in second['questions']] == ['Field: degree\nForm row value: M.S.\nRecorded value: Master of Science']


def test_a_value_that_states_another_fact_or_stays_uncertain_is_reported_as_such(tmp_path):
    a, p = start(tmp_path)
    rows = [{'rowId': 'r', 'values': {'jobTitle': 'Software Engineer', 'company': 'Example Laboratories', 'startDate': '06/2024'}}]
    client = Provider({'r': {'choice': 'r0', 'confidence': 0.93}},
                      {'v0': {'choice': 'different', 'confidence': 0.97}, 'v1': {'choice': 'same', 'confidence': 0.6},
                       'v2': {'choice': 'same', 'confidence': 0.99}})
    planned = run(a, p, client, rows, 'jobData')['rows'][0]
    assert planned['fields'] == {'jobTitle': 'different', 'company': 'unsure', 'startDate': 'same'}


def test_a_section_without_records_needs_no_judgment(tmp_path):
    a, p = start(tmp_path)
    client = Provider()
    result = run(a, p, client, [{'rowId': 'r', 'values': {'language': 'French'}}], 'languageData')
    assert result['rows'] == [{'rowId': 'r', 'state': 'none', 'fields': {}}] and client.calls == []


def test_invalid_rows_and_provider_failures_are_refused_without_a_plan(tmp_path):
    a, p = start(tmp_path)
    for name, rows in (('skillsData', [{'rowId': 'r', 'values': {'a': 'b'}}]), ('jobData', []),
                       ('jobData', [{'rowId': 'r', 'values': {}}]), ('jobData', [{'rowId': 'r', 'values': {'a': ''}}]),
                       ('jobData', [{'rowId': 'r', 'values': {'a': 'b'}}, {'rowId': 'r', 'values': {'a': 'c'}}]),
                       ('jobData', [{'rowId': 'r', 'values': {'a': 'b'}, 'extra': 1}])):
        with pytest.raises(ValueError): run(a, p, Provider(), rows, name)
    with pytest.raises(ValueError, match='AI 服务暂时不可用'):
        run(a, p, Provider(status=503), [{'rowId': 'r', 'values': {'company': 'Example Labs'}}], 'jobData')


def test_thresholds_are_explicit_constants():
    assert block_plans.THRESHOLD == 0.9 and block_plans.SAME_THRESHOLD == 0.9
