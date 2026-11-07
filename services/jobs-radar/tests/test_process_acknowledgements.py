"""Standing process permissions and partial option domains, using synthetic data."""
import json

import pytest

from jobs_radar import ai_answers
from jobs_radar.answer_bindings import answer, checked
from jobs_radar.answer_defaults import default_categories
from jobs_radar.flexible_answers import INSTRUCTIONS
from jobs_radar.profile_text import render_profile
from test_answers import Client, field, mapping, run, save, setup
from test_flexible_answers import proposed
from test_profile_contract import fixture

pytestmark = pytest.mark.usefixtures('model_only')


@pytest.mark.parametrize('fact,concept,selected', [
    (True, 'true', True), (False, 'true', False), (None, 'true', False),
    (False, 'false', True), (True, 'false', False), (None, 'false', False),
])
def test_partial_boolean_domain_selects_only_the_supported_fact(fact, concept, selected):
    f = field(options=[{'value': 'only', 'label': 'Yes' if concept == 'true' else 'No'}])
    plan = mapping(options=[concept])['binding']
    profile = {'employmentData': {} if fact is None else {'eligibilityUS': fact}}
    assert checked(plan, None, f) == plan
    row = answer(plan, None, f, profile, 'synthetic', 'version')
    assert (row is not None) is selected
    if row:
        assert row['value'] == 'only' and not row['needsConfirmation']


def test_disclosure_can_offer_only_the_recorded_nondisclosure_choice():
    f = field(question='Select your disclosure preference.', options=[
        {'value': 'private', 'label': 'Prefer not to disclose'},
    ])
    plan = mapping(route='voluntary_hispanic', options=['undisclosed'])['binding']
    profile = {'employmentData': {'hispanicOrLatino': 'undisclosed'}}
    assert answer(plan, None, f, profile, 'synthetic', 'version')['value'] == 'private'


def test_partial_domain_keeps_placeholder_and_ambiguity_checks():
    f = field(options=[{'value': 'placeholder', 'label': 'Choose an answer'}])
    assert checked(mapping(options=['unused'])['binding'], None, f) is None
    f = field(options=[{'value': 'first', 'label': 'Yes, first category'},
                       {'value': 'second', 'label': 'Yes, second category'}])
    plan = mapping(options=['true', 'true'])['binding']
    assert checked(plan, None, f) == plan
    assert answer(plan, None, f, {'employmentData': {'eligibilityUS': True}}, 'synthetic', 'version') is None


@pytest.mark.parametrize('enabled', [True, False])
def test_standing_process_mapping_handles_a_single_acknowledgement(tmp_path, enabled):
    a, p = setup(tmp_path)
    p = save(a, p, applicationData={'defaultAnswers': ['terms'] if enabled else []})
    f = field(question='I acknowledge the instructions for this recruiting process.',
              type='select-one', options=[{'value': 'ack', 'label': 'Acknowledge'}])
    raw = proposed(state='needs_input', value=None, basis='unknown', evidencePaths=[],
                   reason='缺少额外的历史确认', optionLabelsZh=['确认'])
    client = Client([mapping(route='default.terms', options=['true'])], answers=[raw])
    row = run(a, p, client, [f])['answers'][0]
    assert row['value'] == ('ack' if enabled else None)
    assert row['source'] == ('default' if enabled else 'unknown')
    assert row['needsConfirmation'] is not enabled
    request = json.loads(client.calls[0]['input'])
    assert ('terms' in request['defaultCategories']) is enabled


def test_routine_acknowledgement_can_be_chosen_without_a_reusable_mapping(tmp_path):
    a, p = setup(tmp_path)
    p = save(a, p, applicationData={'defaultAnswers': ['terms']})
    f = field(question='Confirm receipt of the recruitment instructions.',
              options=[{'value': 'confirm', 'label': 'Confirm'}])
    raw = proposed(value='confirm', basis='default', defaultCategory='terms', evidencePaths=[],
                   intent='preference', questionZh='确认招聘流程说明', answerZh='确认', optionLabelsZh=['确认'])
    row = run(a, p, Client([mapping(route='unknown', options=[])], answers=[raw]), [f])['answers'][0]
    assert row['value'] == 'confirm' and row['source'] == 'default' and not row['needsConfirmation']


@pytest.mark.parametrize('question', [
    'Have you already completed the required independent assessment?',
    'Do you hold the required professional qualification?',
    'Do you consent to this process and hold the required professional qualification?',
    'Have you paid the required application fee?',
])
def test_process_permission_does_not_fill_independent_missing_facts(tmp_path, question):
    a, p = setup(tmp_path)
    p = save(a, p, applicationData={'defaultAnswers': ['terms']})
    f = field(question=question, options=[{'value': 'yes', 'label': 'Yes'}])
    raw = proposed(state='needs_input', value=None, basis='unknown', evidencePaths=[],
                   reason='缺少独立事实或承诺依据', optionLabelsZh=['是'])
    row = run(a, p, Client([mapping(route='unknown', options=[])], answers=[raw]), [f])['answers'][0]
    assert row['value'] is None and row['interruptionReason'] == 'missing_fact'


def test_both_engines_receive_the_same_process_acknowledgement_scope():
    profile = fixture()
    profile['applicationData'] = {'defaultAnswers': ['terms']}
    description = default_categories(profile)['terms']
    assert description in render_profile(profile)
    assert 'routine notice or procedural acknowledgements' in description
    assert 'independent completed activities' in description
    # The legacy prompt restates the scope; the simple prompt applies the declaration text itself.
    assert 'routine notice or procedural acknowledgements' in INSTRUCTIONS
    assert 'independent completed activities' in INSTRUCTIONS.lower()
    assert 'never establish facts outside their class' in ai_answers.INSTRUCTIONS
    for instructions in (INSTRUCTIONS, ai_answers.INSTRUCTIONS):
        assert len(instructions.splitlines()) < 30
