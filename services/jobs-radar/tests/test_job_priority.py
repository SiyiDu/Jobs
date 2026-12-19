import json

import pytest

from jobs_radar.job_priority import CROWDED_COMPANY, order, priority, salary


def facts(**values):
    return json.dumps({'sponsorship': 'unstated', 'sponsorship_quote': '', 'min_years': None, 'min_years_quote': '',
                       'early_career': False, 'early_career_quote': '', 'primary_work': 'unknown', 'primary_work_quote': '',
                       'salary_min': None, 'salary_max': None, 'salary_period': 'unstated', 'salary_quote': '', **values})


def rank(title='Software Engineer', family='software', company='fintech_payments', kind='newgrad',
         kept=0, posting=None, started=0, level='new_grad', development=None):
    return priority(kind, title, level, family, company, kept, started, posting, development)[:2]


@pytest.mark.parametrize('direction', ['consumer_internet', 'enterprise_software', 'quant_trading',
                                       'traditional_banking', 'fintech_payments', 'ai_products_infrastructure'])
def test_target_campus_development_includes_specialties(direction):
    assert rank(company=direction, development='specialized')[0] == 1
    assert rank(company=direction, kind='internship', level=None)[0] == 1
    assert rank(company=direction, level='intern')[0] == 1
    assert rank(company=direction, level='junior', development='general')[0] == 2


@pytest.mark.parametrize('direction', ['chips_compute', 'autonomy_robotics_aerospace_defense', 'other', 'unknown', None])
def test_only_general_campus_development_is_first_elsewhere(direction):
    for title in ('Software Engineer, New Grad', 'General Hire', 'Developer, GPU Services', 'Intern'):
        for scope in ('specialized', 'unknown', None):
            assert rank(company=direction, title=title, development=scope)[0] == 2
        assert rank(company=direction, title=title, development='general')[0] == 1
        assert rank(company=direction, title=title, level=None, development='general')[0] == 2


@pytest.mark.parametrize('family,expected', [
    ('software', 1), ('ai_ml', 2), ('data_engineering', 2), ('hardware', 3),
    ('quant', 3), ('qa_ops_support', 3), ('unknown', 2), (None, 2)])
def test_work_evidence_when_scope_is_unavailable(family, expected):
    assert rank(family=family) == (expected, ())
    assert rank(family=family, development='unknown') == (expected, ())


def test_work_evidence_and_scope_are_independent_of_company_and_title_words():
    assert rank(family='ai_ml', development='specialized')[0] == 1
    assert rank(family='software', development='adjacent')[0] == 2
    assert rank(family='software', development='other')[0] == 3
    assert rank(family='unknown', development='general', company=None)[0] == 1
    posting = facts(primary_work='software', primary_work_quote='build ML infrastructure', focus='ml_systems')
    assert rank(family='ai_ml', posting=posting)[0] == 1
    research = facts(primary_work='ai_ml', primary_work_quote='conduct research', focus='research')
    assert rank(posting=research, development='general')[0] == 3


@pytest.mark.parametrize('level', ['junior', 'unspecified', 'mid', None])
def test_only_explicit_campus_openings_reach_first(level):
    early = dict(early_career=True, early_career_quote='recent graduates')
    assert rank(title='New Grad', level=level)[0] == 2
    assert rank(level=level, posting=facts(**early))[0] == 1
    assert rank(level='mid', posting=facts(**early, min_years=1))[0] == 2
    assert rank(level=level, posting=facts(**early, primary_work='ai_ml', primary_work_quote='train models'))[0] == 2
    assert rank(level='new_grad', family='unknown', posting=facts(primary_work='software', primary_work_quote='build APIs'))[0] == 1


@pytest.mark.parametrize('posting,label', [
    (facts(sponsorship='no_sponsorship', sponsorship_quote='We do not sponsor visas'), 'JD 写明不担保'),
    (facts(sponsorship='citizen_or_clearance', sponsorship_quote='Must be a US citizen'), 'JD 要求公民身份或安全许可'),
    (facts(min_years=3, min_years_quote='3+ years of professional experience'), '本科路径要求 3 年全职经验'),
])
def test_cited_cautions_rank_in_tier_three_with_their_quote(posting, label):
    tier, reasons = rank(posting=posting)
    assert tier == 3 and reasons[0]['label'] == label and reasons[0]['quote']


def test_a_senior_level_is_a_caution_for_full_time_roles_only():
    assert rank(level='senior') == (3, ({'label': '标题是高级岗位', 'quote': 'Software Engineer'},))
    assert rank(level='senior', kind='internship') == (1, ())


def test_owner_keep_removes_every_caution():
    posting = facts(sponsorship='no_sponsorship', sponsorship_quote='We do not sponsor visas')
    assert rank(posting=posting, kept=1) == (1, ())
    assert rank(level='senior', kept=1) == (2, ())


@pytest.mark.parametrize('period,top', [('year', 99999), ('hour', 40), ('month', 8000)])
def test_salary_is_for_display_only(period, top):
    posting = facts(salary_period=period, salary_max=top, salary_quote='pay range')
    assert rank(posting=posting) == (1, ())


def test_a_started_role_keeps_its_tier_and_still_lists_its_cautions():
    posting = facts(sponsorship='no_sponsorship', sponsorship_quote='We do not sponsor visas')
    tier, reasons = rank(posting=posting, started=1)
    assert tier == 1 and reasons[0]['label'] == 'JD 写明不担保'
    assert rank(posting=posting, started=1, kept=1) == (1, ())
    assert rank(level='senior', started=1) == (2, ({'label': '标题是高级岗位', 'quote': 'Software Engineer'},))


def test_facts_from_earlier_extraction_rules_rank_without_their_quotes():
    older = json.dumps({'sponsorship': 'no_sponsorship', 'min_years': 5, 'primary_work': 'data_engineering',
                        'salary_period': 'year', 'salary_max': 50000})
    tier, reasons = rank(posting=older)
    assert tier == 3 and len(reasons) == 2 and reasons[0]['quote'] == ''
    assert salary(older) == {'min': None, 'max': 50000, 'period': 'year'}


def test_three_years_is_only_a_caution_for_full_time_roles():
    posting = facts(min_years=3, min_years_quote='3 years')
    assert rank(kind='internship', posting=posting)[0] == 1
    assert rank(posting=facts(min_years=2, min_years_quote='2 years'))[0] == 1


def test_within_a_tier_crowded_companies_come_last():
    keys = sorted([(2, 0), (2, CROWDED_COMPANY), (2, CROWDED_COMPANY - 1), (1, CROWDED_COMPANY), (1, 0), (3, 0)],
                  key=lambda row: order(*row))
    assert keys == [(1, 0), (1, CROWDED_COMPANY), (2, 0), (2, CROWDED_COMPANY - 1), (2, CROWDED_COMPANY), (3, 0)]
    assert order(1, CROWDED_COMPANY) < order(2, 0)


def test_salary_display():
    assert salary(None) is None
    assert salary(facts()) is None
    assert salary(facts(salary_min=1, salary_max=2, salary_period='hour')) == {'min': 1, 'max': 2, 'period': 'hour'}
    assert salary(facts(salary_min=8000, salary_max=9000, salary_period='month')) == {'min': 8000, 'max': 9000, 'period': 'month'}


def test_ranking_properties_across_judgments_and_owner_history():
    from itertools import product
    from jobs_radar import title_levels
    for kind, level, family, company in product(('newgrad','internship'), [*title_levels.LEVELS, None],
            ('software','data_engineering','unknown'), ('fintech_payments','other',None)):
        clean, _ = rank(kind=kind, level=level, family=family, company=company, kept=1)
        for kept, started in product((False,True), repeat=2):
            options = dict(kind=kind, level=level, family=family, company=company, kept=kept, started=started,
                           posting=facts(sponsorship='no_sponsorship', sponsorship_quote='Synthetic restriction'))
            tier, reasons = rank(title='Software Engineer', **options)
            assert tier in (1,2,3)
            assert rank(title='Different title with the same judgments', **options)[0] == tier
            assert tier == (clean if kept or started else 3)
            assert bool(reasons) == (not kept)
            assert kept or any(r['quote'] == 'Synthetic restriction' for r in reasons)


def test_sort_key_is_order_equivalent_to_tier_then_general_then_h1b_then_crowding():
    from itertools import product
    cases = list(product((1,2,3), (0, CROWDED_COMPANY-1,CROWDED_COMPANY,CROWDED_COMPANY+1), (False,True), (False,True)))
    def specification(case):
        tier,recent,no_h1b,general = case
        return tier,not general,no_h1b,recent >= CROWDED_COMPANY
    for left,right in product(cases, repeat=2):
        assert (order(*left) < order(*right)) == (specification(left) < specification(right))
        assert (order(*left) == order(*right)) == (specification(left) == specification(right))
