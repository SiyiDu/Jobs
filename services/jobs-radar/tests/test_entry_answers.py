"""Typed fields filled from a chosen Profile entry, for clients that hold the Profile."""
import asyncio
import json
from datetime import date

import httpx

from jobs_radar import decision_answers, profile_entries
from jobs_radar.answers import Answers
from jobs_radar.field_answers import fields_input
from test_answers import setup, field, save
from test_simple_answers import keyed, answer

PROFILE = dict(
    nameData={'firstName': 'Avery', 'middleName': 'Quinn', 'lastName': 'Stone'},
    contactData={'email': 'avery@example.test', 'phoneNumber': '5550100', 'phoneDeviceType': 'Mobile'},
    addressData={'line1': '1 Example Way', 'city': 'Springfield', 'state': 'Illinois', 'postalCode': '62701', 'country': 'United States'},
    educationData=[
        {'school': 'Example State University', 'degree': 'Bachelor of Science', 'fieldOfStudy': 'Physics',
         'startDate': '2019-09', 'endDate': '2023-05', 'gpa': '3.8/4.0'},
        {'school': 'Example Institute', 'degree': 'Master of Science', 'fieldOfStudy': 'Computer Science',
         'startDate': '2023-09', 'endDate': '2027-05', 'graduationDate': '2027-05-15', 'currentlyAttending': True}],
    jobData=[{'jobTitle': 'Software Intern', 'company': 'Example Labs', 'startDate': '2024-06', 'endDate': '2024-08'}],
    applicationData={'salaryCurrency': 'USD', 'salaryBaseRange': '100000-120000', 'earliestStartDate': '2027-06-01'})


class Provider:
    """Each Decisions request is answered by the next reply map (question name to answer)."""
    def __init__(self, *replies, rows=(), fail=False):
        self.replies, self.rows, self.fail, self.calls = list(replies), list(rows), fail, []

    async def post(self, url, json):
        kind = 'decisions' if url == decision_answers.ENDPOINT else 'model'
        self.calls.append((kind, json))
        if self.fail: return httpx.Response(503, json={'error': {'code': 'server_error'}})
        if kind == 'model':
            text = __import__('json').dumps({'answers': keyed(self.rows)})
            return httpx.Response(200, json={'status': 'completed', 'output': [{'content': [{'type': 'output_text', 'text': text}]}]})
        reply = self.replies.pop(0)
        return httpx.Response(200, json={'answers': [{'name': q['name'], 'type': q['type'], **reply[q['name']]} for q in json['questions']]})


def typed(fid, question, **patch):
    return field(fid, question=question, type='text', options=[]) | patch


def start(tmp_path):
    a, p = setup(tmp_path)
    return a, save(a, p, **PROFILE)


def run(a, p, client, fields, **patch):
    return asyncio.run(Answers(a.store).generate(dict(**p, answerProtocol=3, entryAnswers=True, fields=fields, **patch), client))


def pick(a, p, path):
    """The choice value the entry at this path has in the request."""
    from jobs_radar.profiles import Profiles
    profile = Profiles(a.store).at_version(p['profileId'], p['profileVersion'])
    paths = [item['path'] for item in profile_entries.entries(profile)]
    return f'e{paths.index(path)}'


def test_a_chosen_entry_is_written_by_code_and_a_device_held_entry_is_named_not_shown(tmp_path):
    a, p = start(tmp_path)
    fields = [typed('school', 'Which university awarded your undergraduate degree?'), typed('mail', 'Email address')]
    client = Provider({'school': {'choice': pick(a, p, 'educationData.0.school'), 'confidence': 0.97},
                       'mail': {'choice': pick(a, p, 'contactData.email'), 'confidence': 0.99}})
    rows = {r['fieldId']: r for r in run(a, p, client, fields)['answers']}
    assert rows['school']['kind'] == 'answer' and rows['school']['value'] == 'Example State University'
    assert rows['school']['source'] == 'profile' and rows['school']['entry'] == 'educationData.0.school'
    assert rows['mail']['kind'] == 'entry' and rows['mail']['value'] is None and rows['mail']['entry'] == 'contactData.email'
    request = client.calls[0][1]
    assert [kind for kind, _ in client.calls] == ['decisions']
    described = [choice['description'] for choice in request['questions'][0]['choices']]
    # Both education records are candidates: which one a question means is the judgment's to choose.
    assert any('Education 1' in text and 'Example State University' in text for text in described)
    assert any('Education 2' in text and 'Example Institute' in text for text in described)
    sent = json.dumps(request)
    assert 'avery@example.test' not in sent and '5550100' not in sent
    assert "Contact / email: (kept on the applicant's device)" in described


def test_text_to_write_goes_on_to_the_answer_model_and_a_missing_fact_is_left_with_its_reason(tmp_path):
    a, p = start(tmp_path)
    fields = [typed('why', 'Why do you want this role?', type='textarea'), typed('clearance', 'Security clearance number')]
    client = Provider({'why': {'choice': 'write', 'confidence': 0.98}, 'clearance': {'choice': 'missing', 'confidence': 0.96}},
                      rows=[answer('why', kind='draft', value='I enjoy building reliable systems.')])
    result = run(a, p, client, fields)
    rows = {r['fieldId']: r for r in result['answers']}
    assert rows['why']['kind'] == 'draft'
    assert rows['clearance']['kind'] == 'unknown' and rows['clearance']['interruptionReason'] == 'missing_fact'
    assert [kind for kind, _ in client.calls] == ['decisions', 'model']
    assert [f['fieldId'] for f in json.loads(client.calls[1][1]['input'])['fields']] == ['why']
    assert result['answerUsage']['modelCalls'] == 2


def test_an_uncertain_entry_choice_is_left_as_unsure_never_guessed(tmp_path):
    a, p = start(tmp_path)
    client = Provider({'school': {'choice': pick(a, p, 'educationData.1.school'), 'confidence': 0.55}})
    row = run(a, p, client, [typed('school', 'School')])['answers'][0]
    assert row['kind'] == 'unknown' and row['value'] is None and row['interruptionReason'] == 'answer_unsure'
    assert 'Education 2' in row['reasonZh']


def test_the_control_decides_the_written_form_and_an_open_form_is_one_more_choice(tmp_path):
    a, p = start(tmp_path)
    end = pick(a, p, 'educationData.0.endDate')
    fields = [typed('month', 'Graduation', type='month'), typed('day', 'Graduation date', type='date'),
              typed('text', 'Graduation year'), typed('gpa', 'GPA', type='number')]
    client = Provider({'month': {'choice': end, 'confidence': 0.95}, 'day': {'choice': end, 'confidence': 0.95},
                       'text': {'choice': end, 'confidence': 0.95},
                       'gpa': {'choice': pick(a, p, 'educationData.0.gpa'), 'confidence': 0.95}},
                      {'text': {'choice': 'f3', 'confidence': 0.96}, 'gpa': {'choice': 'f0', 'confidence': 0.93}})
    result = run(a, p, client, fields)
    rows = {r['fieldId']: r for r in result['answers']}
    assert rows['month']['value'] == '2023-05'
    # A history date with month precision uses the recorded filling preference for a full-date control.
    assert rows['day']['value'] == '2023-05-08'
    assert rows['text']['value'] == '2023'
    assert rows['gpa']['value'] == '3.8'
    forms = client.calls[1][1]['questions']
    assert [q['name'] for q in forms] == ['text', 'gpa']
    assert [c['description'].split(' (')[0] for c in forms[1]['choices'][:-1]] == ['3.8', '4.0']
    assert result['answerUsage']['modelCalls'] == 2


def test_a_form_the_entry_cannot_take_is_left_for_the_person(tmp_path):
    a, p = start(tmp_path)
    client = Provider({'day': {'choice': pick(a, p, 'applicationData.salaryBaseRange'), 'confidence': 0.95},
                       'scale': {'choice': pick(a, p, 'educationData.0.gpa'), 'confidence': 0.95}},
                      {'scale': {'choice': 'none', 'confidence': 0.97}})
    rows = {r['fieldId']: r for r in run(a, p, client, [typed('day', 'Date', type='date'),
                                                         typed('scale', 'GPA converted to a 5.0 scale')])['answers']}
    assert rows['day']['kind'] == 'unknown' and rows['day']['interruptionReason'] == 'missing_fact'
    assert rows['scale']['kind'] == 'unknown' and rows['scale']['interruptionReason'] == 'answer_unsure'


def test_choices_see_the_row_and_the_bound_fact_and_use_the_full_choice_limit(tmp_path):
    a, p = start(tmp_path)
    many = field('degree', question='Degree', type='combobox', record={'list': 'educationData', 'index': 1},
                 fact='educationData.1.degree', options=[dict(value=str(n), label=f'Degree {n}') for n in range(200)])
    client = Provider({'degree': {'choice': 'c7', 'confidence': 0.97}})
    result = run(a, p, client, [many])
    assert result['answers'][0]['kind'] == 'answer' and result['answers'][0]['value'] == '7'
    text = client.calls[0][1]['questions'][0]['instructions']
    assert "inside the form row for the applicant's Education 2 (Master of Science, Example Institute)" in text
    assert "This field holds the applicant's Education 2 (Master of Science, Example Institute) / degree: Master of Science." in text
    assert len(client.calls[0][1]['questions'][0]['choices']) == 201


def test_an_unanswered_choice_says_whether_the_fact_is_missing_or_the_choice_uncertain(tmp_path):
    a, p = start(tmp_path)
    client = Provider({'a': {'choice': 'unknown', 'confidence': 0.97}, 'b': {'choice': 'c1', 'confidence': 0.6},
                       'c': {'probability': 0.5}})
    fields = [field('a'), field('b', question='Will you require sponsorship?'),
              field('c', question='I agree', type='checkbox', options=[])]
    rows = {r['fieldId']: r for r in run(a, p, client, fields)['answers']}
    assert rows['a']['interruptionReason'] == 'missing_fact'
    assert rows['b']['interruptionReason'] == 'answer_unsure' and '「Yes」' in rows['b']['reasonZh']
    assert rows['c']['interruptionReason'] == 'answer_unsure'


def test_entry_answers_are_cached_apart_from_the_other_clients_answers(tmp_path):
    a, p = start(tmp_path)
    fields = [typed('school', 'School')]
    first = Provider({'school': {'choice': pick(a, p, 'educationData.0.school'), 'confidence': 0.97}})
    run(a, p, first, fields)
    again = Provider()
    result = run(a, p, again, fields)
    assert result['answers'][0]['value'] == 'Example State University' and result['answerUsage']['cacheHits'] == 1
    assert again.calls == []
    old = Provider(rows=[answer('school', value='Example Institute')])
    plain = asyncio.run(Answers(a.store).generate(dict(**p, answerProtocol=3, fields=fields), old))
    assert plain['answers'][0]['value'] == 'Example Institute' and [kind for kind, _ in old.calls] == ['model']


def test_todays_date_is_asked_again_on_another_day(tmp_path):
    a, p = start(tmp_path)
    fields = [typed('signed', 'Date signed', type='date'), typed('written', 'Today\'s date (MM/DD/YYYY)')]
    on = lambda day: {'additionalContext': json.dumps({'currentLocalDate': day})}  # noqa: E731
    today = pick(a, p, 'calendar.today')
    chosen = {'signed': {'choice': today, 'confidence': 0.99}, 'written': {'choice': today, 'confidence': 0.99}}
    form = {'written': {'choice': 'f2', 'confidence': 0.99}}
    client = Provider(chosen, form, chosen, form, chosen, form)
    rows = {r['fieldId']: r for r in run(a, p, client, fields, **on('2026-11-10'))['answers']}
    assert (rows['signed']['value'], rows['written']['value']) == ('2026-11-10', '11/10/2026')
    assert rows['signed']['signingDate'] is True and rows['written']['signingDate'] is True
    # The same day the date field is reused; a date written in another form is asked again.
    again = run(a, p, client, fields, **on('2026-11-10'))
    assert [r['value'] for r in again['answers']] == ['2026-11-10', '11/10/2026'] and again['answerUsage']['cacheHits'] == 1
    # The next day neither answer is reused.
    later = run(a, p, client, fields, **on('2026-11-11'))
    assert [r['value'] for r in later['answers']] == ['2026-11-11', '11/11/2026'] and later['answerUsage']['cacheHits'] == 0
    assert not client.replies


def test_a_provider_failure_keeps_the_fields_and_the_form(tmp_path):
    a, p = start(tmp_path)
    result = run(a, p, Provider(fail=True), [typed('school', 'School')])
    assert result['answers'][0]['kind'] == 'unknown' and result['answers'][0]['interruptionReason'] == 'ai_unavailable'
    assert result['answerDiagnostics'][0]['engine'] == 'entries'


def test_record_and_fact_are_validated_and_absent_for_other_clients():
    plain = fields_input({'fields': [field()]})['fields'][0]
    assert 'record' not in plain and 'fact' not in plain
    kept = fields_input({'fields': [field(record={'list': 'jobData', 'index': 0}, fact='jobData.0.company')]})['fields'][0]
    assert kept['record'] == {'list': 'jobData', 'index': 0} and kept['fact'] == 'jobData.0.company'
    for bad in ({'record': {'list': 'skillsData', 'index': 0}}, {'record': {'list': 'jobData', 'index': -1}},
                {'record': {'list': 'jobData', 'index': 0, 'extra': 1}}, {'fact': 'jobData.0.company; drop'}, {'fact': 7}):
        try: fields_input({'fields': [field(**bad)]})
        except ValueError: continue
        raise AssertionError(bad)


def test_entries_cover_records_compositions_and_the_written_forms():
    profile = {'profileName': 'Synthetic', 'resumeData': {}, 'websiteData': {}, 'languageData': [], 'skillsData': ['Python', 'SQL'],
               'employmentData': {'gender': 'Female', 'veteran': False}, **PROFILE}
    found = {item['path']: item for item in profile_entries.entries(profile, date(2026, 11, 10))}
    assert found['nameData.fullName']['value'] == 'Avery Quinn Stone'
    assert found['addressData.cityState']['value'] == 'Springfield, Illinois'
    assert found['addressData.fullAddress']['value'] == '1 Example Way, Springfield, Illinois, 62701, United States'
    assert found['contactData.email']['value'] is None and found['contactData.phoneNumber']['value'] is None
    assert found['skillsData']['value'] == 'Python, SQL'
    assert found['calendar.today']['value'] == '2026-11-10'
    assert found['preference.recruitingSource']['value'] == 'LinkedIn'
    assert 'employmentData.veteran' not in found and 'educationData.1.currentlyAttending' not in found
    salary = profile_entries.forms(found['applicationData.salaryBaseRange'])
    assert [name for name, _, _ in salary] == ['range', 'midpoint', 'minimum', 'maximum']
    assert salary[0][1] == 'USD 100,000–120,000 annual base salary' and salary[1][1] == '110000'
    exact = found['educationData.1.graduationDate']
    assert profile_entries.written(exact, 'date') == '2027-05-15' and profile_entries.written(exact, 'month') == '2027-05'
    assert profile_entries.written(found['applicationData.earliestStartDate'], 'date') == '2027-06-01'
    assert profile_entries.record_label(profile, 'jobData', 0) == 'Work experience 1 (Software Intern, Example Labs)'
    assert profile_entries.record_label(profile, 'jobData', 3) is None


def test_a_search_that_found_nothing_asks_the_model_for_another_phrase(tmp_path):
    a, p = start(tmp_path)
    again = typed('school', 'School', type='search-choice', searched=['Example State University'])
    client = Provider(rows=[answer('school', value='Example State')])
    result = run(a, p, client, [again])
    assert result['answers'][0]['value'] == 'Example State'
    assert [kind for kind, _ in client.calls] == ['model']
    sent = json.loads(client.calls[0][1]['input'])['fields'][0]
    assert 'returned no results: Example State University' in sent['description']
    for bad in ([], [''], ['x'] * 6, 'term'):
        try: fields_input({'fields': [field(searched=bad)]})
        except ValueError: continue
        raise AssertionError(bad)


def test_the_labeled_questions_name_entries_the_profile_has_and_are_scored_by_the_threshold():
    import sys
    sys.path.insert(0, str(__import__('pathlib').Path(__file__).resolve().parents[1] / 'deploy'))
    import verify_entry_choices as verify
    data, items, today = verify.load()
    assert len(data['cases']) >= 40 and len(verify.fields(data)) == len(data['cases'])
    paths = [item['path'] for item in items]
    answers = []
    for case in data['cases']:
        wanted = case['accept'][0]
        answers.append((wanted if wanted in verify.OTHER else f'e{paths.index(wanted)}', 0.97))
    assert verify.compare(data, items, answers) == {'questions': len(answers), 'wrong': [], 'unsure': [], 'unanswered': []}
    answers[0], answers[1], answers[2] = ('write', 0.99), (answers[1][0], 0.5), None
    summary = verify.compare(data, items, answers)
    assert [row['question'] for row in summary['wrong']] == ['First Name'] and summary['wrong'][0]['chosen'] == 'write'
    assert [row['question'] for row in summary['unsure']] == ['Last name']
    assert summary['unanswered'] == ['Full legal name']
