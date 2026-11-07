import asyncio
import json
from datetime import date
import httpx
from jobs_radar import decision_answers
from jobs_radar.answer_defaults import answering_settings, default_categories
from jobs_radar.answers import Answers
from jobs_radar.profile_text import render_profile
from test_answers import setup, field, save
from test_simple_answers import keyed, answer


class Provider:
    """Decisions replies by fieldId; the answer model replies with rows."""
    def __init__(self, decisions=None, rows=(), fail=None):
        self.decisions, self.rows, self.fail, self.calls = decisions or {}, list(rows), fail, []

    async def post(self, url, json):
        kind = 'decisions' if url == decision_answers.ENDPOINT else 'model'
        self.calls.append((kind, json))
        if self.fail == kind: raise httpx.ReadTimeout('fixture')
        if kind == 'decisions':
            return httpx.Response(200, json={'answers': [{'name': q['name'], 'type': q['type'], **self.decisions[q['name']]}
                                                         for q in json['questions'] if q['name'] in self.decisions]})
        text = __import__('json').dumps({'answers': keyed(self.rows)})
        return httpx.Response(200, json={'status': 'completed', 'output': [{'content': [{'type': 'output_text', 'text': text}]}]})


def run(a, p, client, fields, **patch):
    return asyncio.run(Answers(a.store, flow='simple').generate(dict(**p, answerProtocol=3, fields=fields, **patch), client))


def text_field(fid='why'):
    return field(fid, question='Why do you want this role?', type='textarea', options=[])


def test_choices_and_checkboxes_use_decisions_and_text_uses_the_model(tmp_path):
    a, p = setup(tmp_path)
    box = field('agree', question='I agree to the terms', type='checkbox', options=[])
    many = field('country', type='select-one', options=[dict(value=str(n), label=f'Option {n}') for n in range(61)])
    client = Provider({'eligible': {'choice': 'c1', 'confidence': 0.97}, 'agree': {'probability': 0.99}},
                      [answer('why', kind='draft', value='I enjoy building reliable systems.'), answer('country', value='3')])
    result = run(a, p, client, [field(), box, text_field(), many])
    rows = {r['fieldId']: r for r in result['answers']}
    assert rows['eligible']['kind'] == 'answer' and rows['eligible']['value'] == 'y'
    assert rows['eligible']['source'] == 'decision' and rows['eligible']['reasonZh'] == ''
    assert rows['agree']['value'] is True
    assert rows['why']['kind'] == 'draft' and rows['country']['value'] == '3'
    kinds = {kind: body for kind, body in client.calls}
    assert [q['name'] for q in kinds['decisions']['questions']] == ['eligible', 'agree']
    assert kinds['decisions']['questions'][1]['type'] == 'predicate'
    assert sorted(json.loads(kinds['model']['input'])['fields'][i]['fieldId'] for i in range(2)) == ['country', 'why']
    shared = json.loads(kinds['decisions']['input'][1]['content'])
    assert 'Profile Name' in shared['profile'] or 'profile Name' in shared['profile']
    assert result['answerUsage'] == {'fieldCount': 4, 'cacheHits': 0, 'modelFields': 4, 'modelCalls': 2}


def test_uncertain_choices_are_left_for_the_person_with_a_hint(tmp_path):
    a, p = setup(tmp_path)
    fields = [field('a'), field('b'), field('c', question='I agree', type='checkbox', options=[])]
    client = Provider({'a': {'choice': 'c1', 'confidence': 0.62}, 'b': {'choice': 'unknown', 'confidence': 0.95},
                       'c': {'probability': 0.5}})
    rows = {r['fieldId']: r for r in run(a, p, client, fields)['answers']}
    assert rows['a']['kind'] == 'unknown' and rows['a']['value'] is None and '「Yes」' in rows['a']['reasonZh']
    assert rows['b']['kind'] == 'unknown' and '没有' in rows['b']['reasonZh']
    assert rows['c']['kind'] == 'unknown'
    assert not any(r.get('interruptionReason') for r in rows.values())


def test_confident_decisions_are_cached_and_uncertain_ones_are_asked_again(tmp_path):
    a, p = setup(tmp_path)
    fields = [field('a'), field('b', question='Will you require sponsorship?')]
    first = Provider({'a': {'choice': 'c1', 'confidence': 0.99}, 'b': {'choice': 'c0', 'confidence': 0.5}})
    run(a, p, first, fields)
    second = Provider({'b': {'choice': 'c0', 'confidence': 0.95}})
    rows = run(a, p, second, fields)
    assert [r['value'] for r in rows['answers']] == ['y', 'n']
    assert rows['answerUsage']['cacheHits'] == 1
    assert [q['name'] for q in second.calls[0][1]['questions']] == ['b']


def test_decision_failure_or_malformed_reply_interrupts_only_those_fields(tmp_path):
    a, p = setup(tmp_path)
    failed = run(a, p, Provider(rows=[answer('why', kind='draft', value='I enjoy building reliable systems.')], fail='decisions'),
                 [field(), text_field()])
    rows = {r['fieldId']: r for r in failed['answers']}
    assert rows['eligible']['interruptionReason'] == 'ai_unavailable' and rows['why']['kind'] == 'draft'
    assert failed['answerDiagnostics'][0]['engine'] == 'decisions'
    malformed = run(a, p, Provider({'eligible': {'choice': 'c9', 'confidence': 0.99}}), [field()])
    assert malformed['answers'][0]['interruptionReason'] == 'answer_missing'


def test_large_option_lists_and_multiselect_stay_with_the_model():
    assert not decision_answers.eligible(field(type='select-multiple'))
    assert not decision_answers.eligible(field(type='select-one', options=[dict(value=str(n), label=str(n)) for n in range(61)]))
    assert not decision_answers.eligible(field(type='search-choice', options=[]))
    assert not decision_answers.eligible(field(type='custom-checkbox'))
    assert decision_answers.eligible(field(type='combobox'))


def profile(**application):
    return {'profileName': 'Synthetic', 'nameData': {}, 'addressData': {}, 'contactData': {}, 'jobData': [],
            'educationData': [{'school': 'Example University', 'degree': "Bachelor's", 'endDate': '2027-05',
                               'graduationDate': '2027-05-17', 'classStanding': 'senior'},
                              {'school': 'Example College', 'degree': "Master's", 'endDate': '2027-12'}],
            'languageData': [], 'resumeData': {}, 'websiteData': {}, 'employmentData': {'eligibilityUS': True},
            'applicationData': application}


def test_work_authorization_settings_follow_status_and_sponsorship():
    student = answering_settings(profile(visaStatus='F-1', sponsorshipNow=True, sponsorshipFuture=True))['workAuthorization']
    assert 'I am authorized to work in the US now' in student and 'never' not in student
    assert 'valid F-1 status lets me lawfully reside in the US' in student and 'not a US citizen or permanent resident' in student
    assert 'choose the one requiring sponsorship' in student and 'H-1B' in student
    intern = answering_settings(profile(visaStatus='F-1', sponsorshipNow=False, sponsorshipFuture=False))['workAuthorization']
    assert 'will not require employer visa sponsorship' in intern and 'H-1B' not in intern
    later = answering_settings(profile(visaStatus='F-1 OPT', sponsorshipNow=False, sponsorshipFuture=True))['workAuthorization']
    assert 'not needed to start, but needed in the future' in later
    citizen = answering_settings(profile(visaStatus='US citizen'))['workAuthorization']
    assert 'any employer' in citizen and 'never claim' not in citizen


def test_answering_settings_render_fixed_text_for_each_choice():
    settings = answering_settings(profile(
        experienceAnswers='positive', marketingConsent='no', contactMethod='text', preferredLocations=['Example City', 'Other City'],
        certificationStatus='none', salaryPreference='custom', salaryCurrency='USD', salaryBaseRange='140000-160000',
        salaryTotalRange='300000+', salaryHourlyRange='50-70'), date(2026, 11, 6))
    assert 'answer affirmatively' in settings['experienceAnswers'] and 'years of experience come from my recorded facts' in settings['experienceAnswers']
    assert 'decline' in settings['marketingConsent'] and 'future positions is recruiting contact, not marketing' in settings['marketingConsent']
    assert settings['contactMethod'] == 'Preferred contact method: text message.'
    assert 'Example City; Other City' in settings['preferredLocations']
    assert settings['certifications'] == 'Professional certifications and licenses: none.'
    assert 'annual base salary 140,000–160,000' in settings['salary'] and '300,000 or more' in settings['salary']
    assert 'hourly pay 50–70' in settings['salary'] and 'midpoint' in settings['salary']
    standing = settings['classStanding']
    assert 'Education 1' in standing and 'the final year' in standing
    assert 'Education 2' in standing and 'second-to-last year' in standing
    assert 'credit my coursework' in answering_settings(profile(experienceAnswers='related'))['experienceAnswers']
    assert 'years or counts' not in answering_settings(profile(experienceAnswers='facts'))['experienceAnswers']
    assert 'salary' not in answering_settings(profile(salaryPreference=''))


def test_settings_reach_the_model_and_agents_without_raw_codes():
    value = profile(experienceAnswers='positive', marketingConsent='no', salaryPreference='negotiable',
                    defaultAnswers=['terms', 'retention'])
    text = render_profile(value, date(2026, 11, 6))
    assert "Answering settings (the applicant's own decisions" in text and 'Fourth year (senior)' in text
    assert not any(code in text for code in (': positive', 'experience Answers', 'marketing Consent', 'salary Preference'))
    terms, retention = default_categories(value)['terms'], default_categories(value)['retention']
    assert 'future recruiting contact' not in terms and 'recruiting contact about my applications' in terms
    assert 'future positions' in retention and retention in text
    assert 'experienceAnswers' in default_categories(value)


def test_saved_profile_with_new_settings_round_trips(tmp_path):
    a, p = setup(tmp_path)
    p = save(a, p, applicationData={'experienceAnswers': 'positive', 'defaultAnswers': ['arrangements', 'references']},
             employmentData={'atLeast18': True, 'militaryService': 'never', 'militarySpouse': False})
    rows = run(a, p, Provider({'eligible': {'choice': 'c1', 'confidence': 0.95}}), [field()])
    assert rows['answers'][0]['value'] == 'y'
