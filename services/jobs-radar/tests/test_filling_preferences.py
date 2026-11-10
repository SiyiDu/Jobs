from jobs_radar.answer_defaults import default_categories, filling_defaults
from jobs_radar.profile_text import render_profile
from jobs_radar import ai_answers
from test_profile_contract import fixture


def test_the_model_receives_preferences_but_disabled_terms_stays_disabled():
    profile=fixture()
    assert set(default_categories(profile))=={'phoneDeviceType','recruitingSource','historyDate'}
    text=render_profile(profile)
    for preference in filling_defaults().values(): assert preference in text
    assert 'I consent to ordinary' not in text
    profile['applicationData']={'defaultAnswers':['terms']}
    assert 'I consent to ordinary' in render_profile(profile)
    assert len(ai_answers.INSTRUCTIONS.splitlines())<30


def test_the_model_receives_the_process_acknowledgement_scope():
    profile = fixture()
    profile['applicationData'] = {'defaultAnswers': ['terms']}
    description = default_categories(profile)['terms']
    assert description in render_profile(profile)
    assert 'routine notice or procedural acknowledgements' in description
    assert 'Payments remain my own decision' in description
    assert 'apply them directly as answers' in ai_answers.INSTRUCTIONS
