"""Which saved answers apply to the job being answered."""
import pytest
from jobs_radar.answer_context import applies, company_key, request_context
from jobs_radar.job_match import job_key
from test_answers import field

URL='https://jobs.ashbyhq.com/example/first/application'
THIRD='https://jobs.ashbyhq.com/unrelated/third/application'
OTHER='https://jobs.ashbyhq.com/example/second/application'
SIBLING='https://jobs.ashbyhq.com/example/sibling/application'


def record(**patch):
    return dict(key='person-answer',question=field()['question'],response='Yes',origin='person',scope='company',ruleVersion=3,
                jobKey=job_key(URL),context={'jobKey':job_key(URL),'companyKey':company_key(job_key(URL)),
                'country':'US','capturedAt':'2026-10-01T00:00:00Z'}) | patch


def elsewhere(**patch):
    key=job_key(THIRD)
    return record(key='elsewhere',question='A different question',jobKey=key,
                  context=record()['context']|{'jobKey':key,'companyKey':company_key(key)})|patch


def before():
    return [record(),record(key='another',question='Another question')]


def moved(**patch):
    # A company answer confirmed again on a sibling job: older extensions moved
    # only its captured job and kept the record's own jobKey.
    return record(context=record()['context']|{'jobKey':job_key(SIBLING),'capturedAt':'2026-10-02T00:00:00Z'})|patch


def at(url, country='US'):
    return request_context({'jobUrl':url,'jobCountry':country})


def test_company_answer_applies_to_another_job_of_that_company_only():
    assert applies(record(), at(OTHER))
    assert not applies(record(), at(THIRD))
    assert not applies(record(scope='job'), at(OTHER)) and applies(record(scope='job'), at(URL))


def test_explicit_global_answer_applies_across_companies():
    assert applies(record(scope='global'), at('https://jobs.ashbyhq.com/different/role/application'))


def test_company_answer_confirmed_on_a_sibling_job_still_applies():
    assert applies(moved(), at(OTHER))


@pytest.mark.parametrize('patch',[{'scope':'job'},{'context':record()['context']|{'jobKey':job_key(THIRD)}}])
def test_disagreeing_job_keys_outside_one_company_answer_do_not_apply(patch):
    assert not applies(moved()|patch, at(OTHER))


@pytest.mark.parametrize('patch',[{'context':{}},{'scope':'invented'},{'context':record()['context']|{'country':'CA'}},
                                  {'context':record()['context']|{'capturedAt':'2999-01-01T00:00:00Z'}}])
def test_answers_without_a_usable_context_do_not_apply(patch):
    assert not applies(record(**patch), at(OTHER))


def test_a_record_without_scope_is_a_job_answer():
    unscoped = {k: v for k, v in record().items() if k != 'scope'}
    assert applies(unscoped, at(URL)) and not applies(unscoped, at(OTHER))


SINCE = '2026-10-05T00:00:00+00:00'
CUSTOM = job_key('https://careers.example.org/jobs/1')


@pytest.mark.parametrize('patch,reasons', [
    ({}, []),
    ({'scope': 'global'}, []),
    ({'context': {**record()['context'], 'capturedAt': '2026-09-01T00:00:00Z'}}, ['profile_changed']),
    ({'scope': 'job'}, ['job_only']),
    ({'origin': 'agent'}, ['not_person']),
    ({'context': {}}, ['missing_context']),
    ({'jobKey': CUSTOM, 'context': {**record()['context'], 'jobKey': CUSTOM, 'companyKey': '',
                                    'capturedAt': '2026-10-06T00:00:00Z'}}, ['no_company']),
    ({'context': {**record()['context'], 'jobKey': job_key(THIRD), 'companyKey': company_key(job_key(THIRD)),
                  'capturedAt': '2026-10-06T00:00:00Z'}}, ['context_mismatch']),
    ({'scope': 'invented'}, ['invalid_record']),
])
def test_reuse_status_names_why_an_answer_is_not_reused_directly(patch, reasons):
    from jobs_radar.answer_context import reuse_status
    row = record(context={**record()['context'], 'capturedAt': '2026-10-06T00:00:00Z'}) | patch
    status = reuse_status(row, SINCE)
    assert {k: status[k] for k in ('direct', 'reasons')} == {'direct': not reasons, 'reasons': reasons}


def test_reuse_status_treats_a_record_without_scope_as_job_only():
    from jobs_radar.answer_context import reuse_status
    row = {k: v for k, v in record(context={**record()['context'], 'capturedAt': '2026-10-06T00:00:00Z'}).items() if k != 'scope'}
    status = reuse_status(row, SINCE)
    assert (status['direct'], status['reasons']) == (False, ['job_only'])


@pytest.mark.parametrize('patch,limits', [
    ({}, ['country_bound']),
    ({'scope': 'global'}, ['country_bound']),
    ({'context': record()['context'] | {'country': ''}}, []),
    ({'scope': 'job'}, []),
    ({'options': ['Yes', 'No']}, ['country_bound', 'options_bound']),
    ({'scope': 'job', 'options': ['Yes', 'No']}, ['options_bound']),
])
def test_reuse_status_names_where_a_reusable_answer_still_is_not_reused(patch, limits):
    from jobs_radar.answer_context import reuse_status
    status = reuse_status(record(context={**record()['context'], 'capturedAt': '2026-10-06T00:00:00Z'}) | patch, SINCE)
    assert status['limits'] == limits
    assert status.get('country') == ('US' if 'country_bound' in limits else None)


def test_a_global_answer_confirmed_under_a_country_applies_where_none_is_named():
    # Regression: a global answer took the page's country and then applied
    # only to forms naming that same country.
    answer = record(scope='global')
    assert applies(answer, at(THIRD, ''))
    assert applies(answer, at(THIRD, 'US'))
    assert not applies(answer, at(THIRD, 'CA'))
    # One country rule for every scope: a company answer bound to a country
    # also applies where a later form names none, never under another country.
    assert applies(record(), at(OTHER, ''))
    assert not applies(record(), at(OTHER, 'CA'))


def test_newer_than_profile_compares_with_when_answer_content_last_changed():
    # Regression: the flag read a context key nothing set, so it was always False.
    from jobs_radar.answer_context import context_records
    rows = [record(), record(key='later', context={**record()['context'], 'capturedAt': '2026-10-06T00:00:00Z'})]
    assert [r['newerThanProfile'] for r in context_records(rows, 'k', at(OTHER), SINCE)] == [False, True]


def test_postings_on_one_avature_career_domain_share_an_employer_key():
    first = job_key('https://careers.mantech.com/en_US/careers/JobDetail/Example/123')
    second = job_key('https://careers.mantech.com/en_US/careers/Register?jobId=456')
    assert first and second and first != second
    assert company_key(first) == company_key(second) is not None
