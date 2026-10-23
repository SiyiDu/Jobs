"""Owner-authorized month convention, with synthetic Profile facts."""
from copy import deepcopy
from datetime import date
import json
import pytest
from jobs_radar.history_dates import history_date, history_form_dates, POLICY_PATH
from jobs_radar.flexible_answers import checked
from test_answers import field, setup, save
from test_flexible_answers import proposed
from test_simple_answers import Client, answer, run


def test_second_monday_for_all_months_preserves_calendar_and_exact_dates():
    for year in range(2024, 2032):
        for month in range(1, 13):
            raw = f'{year:04}-{month:02}'
            result = date.fromisoformat(history_date(raw))
            assert result.weekday() == 0 and 8 <= result.day <= 14
            assert result.strftime('%Y-%m') == raw
    assert history_date('2028-02-29') == '2028-02-29'
    for raw in ('', None, '2027', '2027-00', '2027-13', '2027-02-29', '0000-01', 'present'):
        assert history_date(raw) is None


def test_history_values_keep_sources_and_current_job_boundary():
    profile = {'jobData': [
        {'startDate': '2025-05', 'endDate': '2025-08', 'currentlyWorkHere': False},
        {'startDate': '2026-01-21', 'endDate': '2026-08', 'currentlyWorkHere': True},
    ], 'educationData': [{'startDate': '2021-09', 'endDate': '2027-05', 'graduationDate': '2027-05-26'}]}
    before = deepcopy(profile)
    dates = history_form_dates(profile)
    assert dates['jobData.0.startDate'] == '2025-05-12'
    assert dates['jobData.0.endDate'] == '2025-08-11'
    assert dates['jobData.1.startDate'] == '2026-01-21'
    assert 'jobData.1.endDate' not in dates
    assert dates['educationData.0.endDate'] == '2027-05-26'
    assert profile == before
    profile['educationData'][0]['graduationDate'] = '2027-06-26'
    assert 'educationData.0.endDate' not in history_form_dates(profile)


def test_legacy_accepts_authorized_history_day_but_rejects_another_day():
    profile = {'jobData': [{'startDate': '2025-05'}]}
    f = field(type='date', options=[], question='Employment start date')
    raw = proposed(value='2025-05-12', evidencePaths=['jobData.0.startDate'])
    result = checked(raw, f, profile, 'p', 'v', {})
    assert result['value'] == '2025-05-12'
    assert {'profilePath': POLICY_PATH} in result['evidence']
    assert checked(raw | {'value': '2025-05-01'}, f, profile, 'p', 'v', {}) is None
    assert checked(raw | {'evidencePaths': ['jobData.0.startDate']}, f,
                   {'jobData': [{'startDate': '2025'}]}, 'p', 'v', {}) is None


@pytest.mark.parametrize('value,kind', [('2025-05-12','answer'), ('2025-05-01','unknown')])
def test_simple_receives_calendar_computed_preference_and_validates_full_date(tmp_path, value, kind):
    a, p = setup(tmp_path)
    p = save(a, p, jobData=[{'company':'Example', 'jobTitle':'Engineer', 'startDate':'2025-05', 'endDate':'2025-08', 'currentlyWorkHere':False}])
    client = Client([answer(value=value)])
    f = field(type='date', options=[], question='Employment start date')
    result = run(a, p, client, [f])['answers'][0]
    assert result['kind'] == kind
    prompt = json.loads(client.calls[0]['input'])
    assert '2025-05-12' in json.dumps(prompt)
