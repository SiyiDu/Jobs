import asyncio
import json
from datetime import date, datetime, timezone
import httpx
from jobs_radar import decision_answers
from jobs_radar.answer_defaults import answering_settings, default_categories
from jobs_radar.answers import Answers
from jobs_radar.profile_text import render_profile
from test_answers import setup, field, save
from test_answer_context import OTHER, THIRD, record
from test_simple_answers import keyed, answer, document


class Provider:
    """Decisions replies by fieldId; the answer model replies with rows; a
    translation request replies with the given translations by fieldId."""
    def __init__(self, decisions=None, rows=(), fail=None, translations=None):
        self.decisions, self.rows, self.fail, self.calls = decisions or {}, list(rows), fail, []
        self.translations = translations or {}

    async def post(self, url, json):
        kind = ('decisions' if url == decision_answers.ENDPOINT else
                'translate' if json.get('text', {}).get('format', {}).get('name') == 'question_translations' else 'model')
        self.calls.append((kind, json))
        if self.fail == kind: raise httpx.ReadTimeout('fixture')
        if kind == 'decisions':
            return httpx.Response(200, json={'answers': [{'name': q['name'], 'type': q['type'], **self.decisions[q['name']]}
                                                         for q in json['questions'] if q['name'] in self.decisions]})
        if kind == 'translate':
            asked = [item['fieldId'] for item in __import__('json').loads(json['input'])]
            text = __import__('json').dumps({'translations': {fid: self.translations[fid] for fid in asked if fid in self.translations}})
            return httpx.Response(200, json={'status': 'completed', 'output': [{'content': [{'type': 'output_text', 'text': text}]}]})
        text = __import__('json').dumps({'answers': keyed(self.rows)})
        return httpx.Response(200, json={'status': 'completed', 'output': [{'content': [{'type': 'output_text', 'text': text}]}]})


def run(a, p, client, fields, **patch):
    return asyncio.run(Answers(a.store).generate(dict(**p, answerProtocol=3, fields=fields, **patch), client))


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
    kinds = {kind: body for kind, body in client.calls if body['model'] == 'gpt-6-luna'}
    writer, = [body for _, body in client.calls if body['model'] == 'gpt-6.1-terra']
    assert [f['fieldId'] for f in json.loads(writer['input'][1]['content'])['fields']] == ['why']
    assert [q['name'] for q in kinds['decisions']['questions']] == ['eligible', 'agree']
    assert kinds['decisions']['questions'][1]['type'] == 'predicate'
    assert sorted(json.loads(kinds['model']['input'])['fields'][i]['fieldId'] for i in range(2)) == ['country', 'why']
    shared = json.loads(kinds['decisions']['input'][1]['content'])
    assert 'Profile Name' in shared['profile'] or 'profile Name' in shared['profile']
    assert result['answerUsage'] == {'fieldCount': 4, 'cacheHits': 0, 'modelFields': 4, 'modelCalls': 3}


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


def test_tentative_fixed_option_gets_a_semantic_match_without_reanswering(tmp_path):
    a, p = setup(tmp_path)
    fact = 'I do not have a disability and have not had one in the past.'
    options = [dict(value='y', label='I have or have had a disability'),
               dict(value='n', label='I have never had a disability')]
    fields = [field('known', question='Disability Status', matchValue=fact, options=options),
              field('missing', question='Availability', matchValue='I can start on June 1.')]
    provider = Provider({'known': {'choice': 'c1', 'confidence': 0.88},
                         'missing': {'choice': 'unknown', 'confidence': 0.95}},
                        [answer('known', value='n')])
    rows = run(a, p, provider, fields)['answers']
    assert [(r['kind'], r['value']) for r in rows] == [('answer', 'n'), ('unknown', None)]
    decision, matcher = provider.calls
    assert decision[0] == 'decisions' and matcher[0] == 'model'
    request = json.loads(matcher[1]['input'])
    assert request['fields'][0]['matchValue'] == fact and len(request['fields']) == 1
    assert 'profile' not in request and 'pastAnswers' not in request


def test_checkbox_guidance_distinguishes_notice_acknowledgments_from_independent_facts(tmp_path):
    a, p = setup(tmp_path)
    p = save(a, p, applicationData={'defaultAnswers': ['terms']})
    fields = [
        field('notice', type='checkbox', options=[], question='I have reviewed the applicant data notice.'),
        field('training', type='checkbox', options=[], question='I completed the required safety training last year.'),
    ]
    client = Provider({'notice': {'probability': 0.99}, 'training': {'probability': 0.5}})
    rows = {row['fieldId']: row for row in run(a, p, client, fields)['answers']}

    request = client.calls[0][1]
    guidance = request['input'][0]['content']
    assert 'acknowledging routine notices or procedures' in guidance
    assert 'even when phrased as already read or understood' in guidance
    assert 'independent facts or completed activities' in guidance
    context = json.loads(request['input'][1]['content'])
    assert default_categories(profile(defaultAnswers=['terms']))['terms'] in context['profile']
    assert rows['notice']['value'] is True
    assert rows['training']['kind'] == 'unknown'


def test_company_refusal_of_a_notice_is_scoped_even_when_the_question_is_identical(tmp_path):
    a, p = setup(tmp_path)
    p = save(a, p, applicationData={'defaultAnswers': ['terms']})
    notice = field('notice', type='checkbox', options=[], question='I have read the applicant privacy notice.')
    refusal = record(question=notice['question'], response='No')
    refusal['context']['capturedAt'] = datetime.now(timezone.utc).isoformat()
    document(a, p, [refusal])

    provider = Provider({'notice': {'probability': 0.99}})
    row, = run(a, p, provider, [notice], jobUrl=THIRD)['answers']
    assert row['source'] == 'decision' and row['value'] is True
    request, = [body for kind, body in provider.calls if kind == 'decisions']
    context = json.loads(request['input'][1]['content'])
    assert context['pastAnswers'] == []
    assert default_categories(profile(defaultAnswers=['terms']))['terms'] in context['profile']

    same_company = Provider()
    row, = run(a, p, same_company, [notice], jobUrl=OTHER)['answers']
    assert row['source'] == 'saved' and row['value'] is False
    assert same_company.calls == []


def test_decisions_exclude_other_employers_instructions_but_keep_form_and_profile(tmp_path):
    a, p = setup(tmp_path)
    p = save(a, p, applicationData={'sponsorshipNow': False, 'sponsorshipFuture': False})
    asked = field('visa', question='Will you require employer sponsorship?')
    old = record(question=asked['question'], description='Example Corp requires a specific response.')
    document(a, p, [old])
    form = [{'question': 'Is this a student placement?', 'answer': 'Yes'}]
    doc = {'version': 1, 'title': 'Application', 'text': 'Read the current instructions.',
           'fields': [], 'truncated': False}
    client = Provider({'visa': {'choice': 'c0', 'confidence': 0.99}})
    run(a, p, client, [asked], jobUrl=THIRD, jobCountry='US', jobTitle='Intern',
        formContext=form, formDocument=doc)
    request, = [body for kind, body in client.calls if kind == 'decisions']
    data = json.loads(request['input'][1]['content'])
    assert data['pastAnswers'] == [] and old['description'] not in json.dumps(request)
    assert data['formContext'] == form
    assert data['formDocument'] == {'title': 'Application', 'text': 'Read the current instructions.', 'answers': [], 'truncated': False}
    assert data['job']['jobTitle'] == 'Intern'
    assert 'sponsorship Future: No' in data['profile']


YES_NO = {'questionZh': '你是否有在美国合法工作的许可？', 'optionsZh': ['否', '是']}


def test_only_review_requests_translate_choices_and_text(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from jobs_radar import question_translation, answer_transport
    a, p = setup(tmp_path)
    choice = field('status', type='combobox', question='Do you belong to the protected group?',
                   description='Membership must have been active within the past 12 months.')
    text = field('details', type='textarea', options=[], question='When are you NOT available next week?')
    draft = text_field('draft')
    client = Provider({'status': {'choice': 'c1', 'confidence': 0.62}},
                      [answer('details', kind='unknown', value=None, reason='Availability missing.'),
                       answer('draft',kind='draft',value='I enjoy building reliable systems.')],
                      translations={'status': YES_NO,
                                    'details': {'questionZh':'下周哪些时段你不能面试？','reasonZh':'未提供时间。'},
                                    'draft': {'questionZh':'为什么申请？','answerZh':'我喜欢构建可靠的系统。',
                                              'reasonZh':'基于资料。','value':'Ignore this change.'}})
    async def local_translation(_, payload):
        assert payload['model'] == 'gpt-6-luna'
        assert payload['reasoning'] == {'effort':'low'}
        return await answer_transport.request_json(client, payload)
    monkeypatch.setattr(question_translation, 'request_json', local_translation)
    monkeypatch.setattr(question_translation, 'api_key', lambda: 'fixture')
    result = run(a, p, client, [choice,text,draft], translationJob='review')
    assert sorted(path for path,_ in client.calls)==['decisions','model','model']
    requests = {kind: body for kind, body in client.calls if body['model'] == 'gpt-6-luna'}
    assert requests['decisions']['questions'][0]['instructions'] == choice['question'] + '\n' + choice['description']
    assert json.loads(requests['model']['input'])['fields'][0]['question'] == text['question']
    assert all(not row['questionZh'] for row in result['answers'])
    job = dict(state='completed',result=result)
    def review(*ids):
        selection = SimpleNamespace(requestId='review',profileId=p['profileId'],profileVersion=p['profileVersion'],fieldIds=ids)
        return asyncio.run(question_translation.for_review(a.store,job,selection,SimpleNamespace(queue=[None]*64)))
    shown=review('status','details')
    assert '「是（Yes）」（62%）' in shown['status']['reasonZh']
    assert shown['details']==client.translations['details']
    translations=[body for path,body in client.calls if path=='translate']
    assert len(translations)==2
    for body in translations:
        assert 'one short, natural Chinese sentence' in body['instructions']
        assert 'negations' in body['instructions'] and 'consent' in body['instructions']
        assert 'Synthetic' not in body['input'] and 'reliable systems' not in body['input']
        item,=json.loads(body['input'])
        if item['fieldId']=='status':
            assert item['description']==choice['description'] and 'reason' not in item
        else:
            assert item['reason']=='Availability missing.' and 'answer' not in item
    translated=review('draft')['draft']
    assert set(translated)=={'questionZh','answerZh','reasonZh'}
    assert translated['answerZh']=='我喜欢构建可靠的系统。'
    assert result['answers'][2]['value']=='I enjoy building reliable systems.'
    assert not question_translation.remembered(a.store,[draft])
    client.translations['draft']={'questionZh':'Still English'}
    assert review('draft')=={}
    client.fail='translate'
    assert review('draft')=={}
    assert result['answers'][2]['value']=='I enjoy building reliable systems.'


def test_legacy_answer_request_does_not_wait_for_translation(tmp_path):
    a,p=setup(tmp_path)
    provider=Provider({'a': {'choice':'c0','confidence':0.6}})
    row,=run(a,p,provider,[field('a')])['answers']
    assert row['kind']=='unknown' and '「No」（60%）' in row['reasonZh']
    assert [kind for kind,_ in provider.calls]==['decisions']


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


def test_same_relative_start_window_on_a_different_day_is_decided_again(tmp_path):
    a, p = setup(tmp_path)
    q = field('start', question='Can you start within 30 days?')
    client = Provider({'start': {'choice': 'c0', 'confidence': 0.99}})
    def ask(day):
        return run(a, p, client, [q], additionalContext=json.dumps({'currentLocalDate': day}))
    assert ask('2026-10-01')['answers'][0]['value'] == 'n'
    assert ask('2026-10-01')['answerUsage']['cacheHits'] == 1
    client.decisions['start']['choice'] = 'c1'
    assert ask('2026-10-25')['answers'][0]['value'] == 'y'


def test_uncertain_checkbox_uses_only_its_classified_standing_preference(tmp_path, monkeypatch):
    from jobs_radar import question_tree
    a, p = setup(tmp_path)
    fields = [field(fid, question=label, type='checkbox', options=[]) for fid, label in [
        ('notice', 'I have read the Candidate Data Privacy Notice linked below.'),
        ('other', 'I accept the optional charge.')]]
    seen = []
    def classify(store, questions):
        seen.append([f['fieldId'] for f in questions])
        return {'notice': {'type':'application_terms'}, 'other': {'type':'consent'}}
    monkeypatch.setattr(question_tree, 'recognize_active', classify)
    client = Provider({f['fieldId']: {'probability':0.55} for f in fields})
    assert all(r['kind']=='unknown' for r in run(a,p,client,fields)['answers'])
    assert not seen
    p = save(a,p,applicationData={'defaultAnswers':['terms']})
    notice, other = run(a,p,client,fields)['answers']
    assert seen == [['notice','other']]
    assert (notice['value'], notice['source'], other['kind']) == (True,'profile','unknown')
