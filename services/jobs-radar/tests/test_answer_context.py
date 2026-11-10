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
