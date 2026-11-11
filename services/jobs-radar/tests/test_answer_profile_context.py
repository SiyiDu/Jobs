import copy
import json
from datetime import date
import pytest
from jobs_radar import ai_answers
from jobs_radar.answer_defaults import (DECLARATION_COVERS, DEFAULT_DESCRIPTIONS, NOTE_SECTIONS, declarations,
                                        default_categories, note_sections)
from jobs_radar.profile_contract import SCHEMA,project_answer_profile
from jobs_radar.profile_text import render_profile
from test_answers import setup,save,field
from test_decision_answers import Provider, run
from test_profile_contract import fixture
from jobs_radar.profiles import Profiles

APPLICATION = SCHEMA['properties']['applicationData']['properties']
UNRECORDED = DEFAULT_DESCRIPTIONS['unrecorded']


def synthetic(**application):
    return {**fixture(), 'applicationData': application}

def test_new_fields_survive_profile_and_answer_projection(tmp_path):
    a,p=setup(tmp_path);p=save(a,p,projectData=[dict(name='Synthetic project',link='https://example.com',startDate='2026-01',endDate='2026-05',description='Python')],employmentData={'citizenships':['China'],'identityDefaults':'cis_heterosexual'},applicationData={'visaStatus':'F-1 OPT','defaultSource':'Company website','availableUntil':'2027-08-31','defaultAnswers':['government']})
    profile=Profiles(a.store).at_version(p['profileId'],p['profileVersion'])
    projected=project_answer_profile(profile,partial=False)
    assert projected['projectData']==profile['projectData'] and projected['employmentData']==profile['employmentData']
    assert set(SCHEMA['x-answerProjection'])==set(SCHEMA['properties'])

@pytest.mark.parametrize('parts',[{'applicationData':{'visaStatus':'made up'}},{'applicationData':{'defaultAnswers':['not_a_category']}},{'applicationData':{'availableUntil':'2027-05'}},{'employmentData':{'identityDefaults':'no'}},{'projectData':[{'name':'x','password':'secret'}]}])
def test_invalid_new_fields_rejected_without_provider(tmp_path,parts):
    a,p=setup(tmp_path)
    with pytest.raises(ValueError):save(a,p,**parts)


def test_every_declaration_category_has_a_label_and_fixed_text():
    categories = set(APPLICATION['defaultAnswers']['items']['enum'])
    assert categories == set(SCHEMA['x-defaultAnswers']) == set(DEFAULT_DESCRIPTIONS)
    assert set(DECLARATION_COVERS) == {'unrecorded'}
    assert set(DECLARATION_COVERS['unrecorded']) == {
        'government', 'clearance', 'obligations', 'criminal', 'termination', 'conflicts', 'referral'}


def test_unrecorded_declaration_reaches_the_model_and_agents_in_place_of_what_it_covers():
    enabled = ['government', 'clearance', 'unrecorded', 'terms', 'referral', 'screening']
    value = synthetic(defaultAnswers=enabled)
    original = copy.deepcopy(value)
    text = render_profile(value, date(2026, 11, 10))
    assert text.count(UNRECORDED) == 1
    assert list(declarations(value)) == ['unrecorded', 'terms', 'screening']
    for key in DECLARATION_COVERS['unrecorded']: assert DEFAULT_DESCRIPTIONS[key] not in text
    for key in ('terms', 'screening'): assert DEFAULT_DESCRIPTIONS[key] in text
    # Declarations keep their block: after the facts, before the filling preferences.
    assert text.index('Standard declarations:') < text.index(UNRECORDED) < text.index('Filling preferences')
    policy = default_categories(value)
    assert policy['unrecorded'] == UNRECORDED and 'government' not in policy and 'terms' in policy
    # The applicant's own category choices stay stored for when the declaration is turned off.
    assert value == original


def test_single_circumstance_declarations_are_unchanged_without_the_unrecorded_declaration():
    value = synthetic(defaultAnswers=['government', 'clearance', 'terms'])
    text = render_profile(value, date(2026, 11, 10))
    assert UNRECORDED not in text and 'unrecorded' not in default_categories(value)
    for key in ('government', 'clearance', 'terms'): assert DEFAULT_DESCRIPTIONS[key] in text
    assert 'Standard declarations:' not in render_profile(synthetic(), date(2026, 11, 10))


def test_unrecorded_declaration_names_its_scope_precedence_and_other_sources():
    sentences = UNRECORDED.split('. ')
    assert len(sentences) == 5
    record, absent, scope, precedence, sources = sentences
    assert 'record every special circumstance that applies to me' in record
    assert 'do not record' in absent and 'I do not have it and have not had it' in absent
    for circumstance in ('relative', 'government official', 'government employment', 'military service', 'security clearance',
                         'restrictive agreement', 'criminal, legal or disciplinary record', 'termination', 'sanctions',
                         'conflict of interest', 'referral', 'other circumstances of the same kind'):
        assert circumstance in scope
    assert precedence == 'A recorded circumstance is always answered as recorded'
    # The boundary says where these answers come from, as a positive statement.
    for subject in ('Work authorization', 'visa sponsorship', 'age', 'education and degrees', 'experience',
                    'gender', 'ethnicity', 'disability', 'veteran status'):
        assert subject in sources
    assert sources.endswith('each answered from its own Profile entries and answering settings.')
    assert not any(word in f' {sources.lower()} ' for word in (' not ', ' never ', ' no ', "n't"))
    assert len(ai_answers.INSTRUCTIONS.splitlines()) <= 30


def test_recorded_facts_stay_beside_the_unrecorded_declaration():
    value = synthetic(defaultAnswers=['unrecorded'], hasRelatedPeopleAtWork=True,
                      notes={'circumstances': 'Synthetic: a cousin works at Example Corp.'})
    value['employmentData'] = {'usSecurityClearanceStatus': 'Currently active', 'militaryService': 'veteran'}
    text = render_profile(value, date(2026, 11, 10))
    for fact in ('has Related People At Work: Yes', 'us Security Clearance Status: Currently active',
                 'Veteran, separated from military service', 'a cousin works at Example Corp.'):
        assert fact in text and text.index(fact) < text.index(UNRECORDED)


def test_note_sections_match_the_schema_and_the_fixed_headings():
    assert list(SCHEMA['x-noteSections']) == list(NOTE_SECTIONS)
    assert [*APPLICATION['notes']['properties'], 'other'] == list(NOTE_SECTIONS)
    assert len(NOTE_SECTIONS) <= 7 and APPLICATION['notes']['additionalProperties'] is False


def test_each_filled_note_section_reaches_the_model_under_its_own_heading():
    value = synthetic(pronouns='They/them', defaultAnswers=['terms'], aiNotes='Synthetic unsorted line.\nSecond unsorted line.',
                      notes={'education': 'Synthetic education note.', 'circumstances': '  Synthetic circumstance note.\n',
                             'preferences': '   ', 'identity': ''})
    assert note_sections(value) == {
        'circumstances': 'Synthetic circumstance note.', 'education': 'Synthetic education note.',
        'other': 'Synthetic unsorted line.\nSecond unsorted line.'}
    text = render_profile(value, date(2026, 11, 10))
    blocks = [f'\n\n{NOTE_SECTIONS[key]}:\n{note}\n' for key, note in note_sections(value).items()]
    positions = [text.index(block) for block in blocks]
    # Section order, after the facts and before the settings and declarations.
    assert positions == sorted(positions)
    assert text.index('application Data / pronouns: They/them') < positions[0]
    assert positions[-1] < text.index('Standard declarations:')
    for heading in (NOTE_SECTIONS['preferences'], NOTE_SECTIONS['identity'], NOTE_SECTIONS['authorization']):
        assert heading not in text
    assert 'ai Notes' not in text and 'application Data / notes' not in text
    assert text.count('Synthetic unsorted line.') == 1


def test_earlier_unsorted_notes_alone_still_reach_the_model():
    text = render_profile(synthetic(aiNotes='Synthetic earlier note.'), date(2026, 11, 10))
    assert f'\n\n{NOTE_SECTIONS["other"]}:\nSynthetic earlier note.\n' in text
    assert note_sections(synthetic()) == {} and 'Notes on' not in render_profile(synthetic(), date(2026, 11, 10))


def test_notes_and_the_unrecorded_declaration_reach_both_answer_calls(tmp_path):
    a, p = setup(tmp_path)
    notes = {'circumstances': 'Synthetic: a cousin works at Example Corp.', 'authorization': 'Synthetic authorization note.'}
    p = save(a, p, applicationData={'notes': notes, 'aiNotes': 'Synthetic unsorted note.', 'defaultAnswers': ['unrecorded', 'conflicts']})
    stored = Profiles(a.store).at_version(p['profileId'], p['profileVersion'])
    assert stored['applicationData']['notes'] == notes and stored['applicationData']['aiNotes'] == 'Synthetic unsorted note.'
    assert project_answer_profile(stored, partial=False)['applicationData'] == stored['applicationData']
    provider = Provider({'eligible': {'choice': 'c1', 'confidence': 0.95}})
    run(a, p, provider, [field(), field('why', type='textarea', options=[], question='Anything else?')])
    assert sorted(kind for kind, _ in provider.calls) == ['decisions', 'model']
    for kind, body in provider.calls:
        readable = json.loads(body['input'][-1]['content'] if kind == 'decisions' else body['input'])['profile']
        assert UNRECORDED in readable and DEFAULT_DESCRIPTIONS['conflicts'] not in readable
        assert f'{NOTE_SECTIONS["circumstances"]}:\nSynthetic: a cousin works at Example Corp.' in readable
        assert f'{NOTE_SECTIONS["authorization"]}:\nSynthetic authorization note.' in readable
        assert f'{NOTE_SECTIONS["other"]}:\nSynthetic unsorted note.' in readable


@pytest.mark.parametrize('application', [
    {'notes': {'unsorted': 'x'}}, {'notes': {'education': 1}}, {'notes': ['x']}, {'notes': {'circumstances': 'x' * 8001}},
    {'defaultAnswers': ['unrecorded', 'everything']}])
def test_invalid_notes_and_declarations_rejected_without_provider(tmp_path, application):
    a, p = setup(tmp_path)
    with pytest.raises(ValueError): save(a, p, applicationData=application)
