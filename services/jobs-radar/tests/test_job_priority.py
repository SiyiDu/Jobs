import json

import pytest

from jobs_radar.job_priority import priority, salary


def facts(**values):
    return json.dumps({'sponsorship': 'unstated', 'sponsorship_quote': '', 'min_years': None, 'min_years_quote': '',
                       'early_career': False, 'early_career_quote': '', 'primary_work': 'unknown', 'primary_work_quote': '',
                       'salary_min': None, 'salary_max': None, 'salary_period': 'unstated', 'salary_quote': '', **values})


def rank(title='Software Engineer', family='software', selected=1, kind='newgrad', kept=0, posting=None, started=0, level='entry'):
    return priority(kind, title, level, family, selected, kept, started, posting)


@pytest.mark.parametrize('level,selected,family,kind,title,expected', [
    ('entry', 1, 'software', 'newgrad', 'Software Engineer', 1),
    ('intern', 1, 'software', 'newgrad', 'Software Engineer', 1),
    (None, 1, 'software', 'internship', 'Backend Engineer', 1),
    ('entry', 0, 'software', 'newgrad', 'Software Engineer', 2),
    ('entry', None, 'software', 'newgrad', 'Software Engineer', 2),
    (None, 1, 'software', 'newgrad', 'Software Engineer', 3),
    ('unspecified', 1, 'software', 'newgrad', 'Software Engineer', 3),
    ('mid', 1, 'software', 'newgrad', 'Software Engineer', 3),
    ('entry', 1, 'ai_ml', 'newgrad', 'Machine Learning Engineer', 3),
    ('entry', 1, 'quant', 'newgrad', 'Quantitative Developer', 1),
    ('entry', 1, 'quant', 'newgrad', 'Quantitative Trader', 2),
    ('entry', 1, 'unknown', 'newgrad', 'Member of Technical Staff', 2),
])
def test_tiers_from_level_company_and_family(level, selected, family, kind, title, expected):
    assert rank(title, family, selected, kind, level=level)[0] == expected


def test_ranking_reads_the_judged_level_and_never_the_title_wording():
    # Wording that the earlier title patterns misread in both directions.
    for title in ('Senior Staff Principal Lead Engineer', 'Software Engineer, New Grad',
                  'Senior Software Engineer, Internal Tools', 'Senior Associate, Software Engineer'):
        assert rank(title, level=None)[0] == 3
        assert rank(title, level='entry')[0] == 1
        tier, reasons = rank(title, level='senior')
        assert tier == 4 and reasons == ({'label': '标题是高级岗位', 'quote': title},)


def test_posting_evidence_raises_a_title_without_a_level_and_can_change_the_work():
    assert rank(level=None)[0] == 3
    assert rank(level=None, posting=facts(early_career=True, early_career_quote='recent graduates'))[0] == 1
    assert rank(level=None, posting=facts(early_career=True, early_career_quote='new grads', primary_work='ai_ml', primary_work_quote='train models'))[0] == 3


@pytest.mark.parametrize('posting,label', [
    (facts(sponsorship='no_sponsorship', sponsorship_quote='We do not sponsor visas'), 'JD 写明不担保'),
    (facts(sponsorship='citizen_or_clearance', sponsorship_quote='Must be a US citizen'), 'JD 要求公民身份或安全许可'),
    (facts(min_years=3, min_years_quote='3+ years of professional experience'), '本科路径要求 3 年全职经验'),
    (facts(primary_work='data_engineering', primary_work_quote='build ETL pipelines'), '数据工程岗位'),
    (facts(salary_period='year', salary_min=80000, salary_max=95000, salary_quote='$80,000 - $95,000'), '薪资上限低于 100k'),
])
def test_cited_posting_facts_are_not_recommended_with_the_quote(posting, label):
    tier, reasons = rank(posting=posting)
    assert tier == 4 and reasons[0]['label'] == label and reasons[0]['quote']


def test_a_senior_level_is_a_caution_for_full_time_roles_only():
    assert rank(level='senior')[0] == 4
    assert rank(level='senior', kind='internship')[0] == 1


def test_owner_keep_removes_every_caution():
    posting = facts(sponsorship='no_sponsorship', sponsorship_quote='We do not sponsor visas')
    assert rank(posting=posting, kept=1) == (1, ())
    assert rank(level='senior', kept=1)[0] == 3


@pytest.mark.parametrize('kind,period,top,expected', [
    ('newgrad', 'year', 100000, 1), ('newgrad', 'hour', 40, 1), ('internship', 'year', 60000, 1), ('newgrad', 'year', 99999, 4),
    ('newgrad', 'month', 9000, 1), ('newgrad', 'month', 8000, 4), ('internship', 'month', 4000, 1),
])
def test_salary_floor_applies_only_to_full_time_annual_ranges(kind, period, top, expected):
    posting = facts(salary_period=period, salary_max=top, salary_quote='pay range')
    assert rank(kind=kind, posting=posting)[0] == expected


def test_a_started_role_keeps_its_tier_and_still_lists_its_cautions():
    posting = facts(sponsorship='no_sponsorship', sponsorship_quote='We do not sponsor visas')
    tier, reasons = rank(posting=posting, started=1)
    assert tier == 1 and reasons[0]['label'] == 'JD 写明不担保'
    assert rank(posting=posting, started=1, kept=1) == (1, ())
    assert rank(level='senior', started=1)[0] == 3


def test_facts_from_earlier_extraction_rules_rank_without_their_quotes():
    older = json.dumps({'sponsorship': 'no_sponsorship', 'min_years': 5, 'primary_work': 'data_engineering',
                        'salary_period': 'year', 'salary_max': 50000})
    tier, reasons = rank(posting=older)
    assert tier == 4 and len(reasons) == 4 and reasons[0]['quote'] == ''
    assert salary(older) == {'min': None, 'max': 50000, 'period': 'year'}


def test_three_years_is_only_a_caution_for_full_time_roles():
    posting = facts(min_years=3, min_years_quote='3 years')
    assert rank(kind='internship', posting=posting)[0] == 1
    assert rank(posting=facts(min_years=2, min_years_quote='2 years'))[0] == 1


def test_salary_display():
    assert salary(None) is None
    assert salary(facts()) is None
    assert salary(facts(salary_min=1, salary_max=2, salary_period='hour')) == {'min': 1, 'max': 2, 'period': 'hour'}
    assert salary(facts(salary_min=8000, salary_max=9000, salary_period='month')) == {'min': 8000, 'max': 9000, 'period': 'month'}
