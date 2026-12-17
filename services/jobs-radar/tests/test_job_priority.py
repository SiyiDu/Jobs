import json

import pytest

from jobs_radar.company_directions import TARGET_SHARE
from jobs_radar.job_priority import CROWDED_COMPANY, general_title, order, priority, salary


def facts(**values):
    return json.dumps({'sponsorship': 'unstated', 'sponsorship_quote': '', 'min_years': None, 'min_years_quote': '',
                       'early_career': False, 'early_career_quote': '', 'primary_work': 'unknown', 'primary_work_quote': '',
                       'salary_min': None, 'salary_max': None, 'salary_period': 'unstated', 'salary_quote': '', **values})


def direction(choice, **probabilities):
    return choice, json.dumps(probabilities or {choice: 0.9})


# A responding direction chosen with less than the title-level confidence still counts.
FINTECH = direction('fintech_payments', fintech_payments=0.83, traditional_banking=0.12, other=0.05)
QUANT = direction('quant_trading', quant_trading=0.97, traditional_banking=0.03)
CONSUMER = direction('consumer_internet', consumer_internet=0.95, other=0.05)
AI = direction('ai_products_infrastructure', ai_products_infrastructure=0.9, enterprise_software=0.1)
ENTERPRISE = direction('enterprise_software', enterprise_software=0.9, fintech_payments=0.1)
UNKNOWN = direction('unknown', unknown=0.7, other=0.3)
UNJUDGED = (None, None)


def rank(title='Software Engineer', family='software', company=FINTECH, kind='newgrad', kept=0, posting=None, started=0, level='new_grad'):
    return priority(kind, title, level, family, company[1], kept, started, posting)[:2]


@pytest.mark.parametrize('level,company,family,kind,title,expected', [
    ('new_grad', FINTECH, 'software', 'newgrad', 'Software Engineer', 1),
    ('new_grad', QUANT, 'software', 'newgrad', 'Software Engineer', 1),
    ('new_grad', CONSUMER, 'software', 'newgrad', 'Software Engineer', 1),
    ('intern', FINTECH, 'software', 'newgrad', 'Software Engineer', 1),
    (None, CONSUMER, 'software', 'internship', 'Backend Engineer', 1),
    ('new_grad', AI, 'software', 'newgrad', 'Software Engineer', 1),
    ('new_grad', ENTERPRISE, 'software', 'newgrad', 'Software Engineer', 2),
    ('new_grad', UNKNOWN, 'software', 'newgrad', 'Software Engineer', 2),
    ('new_grad', UNJUDGED, 'software', 'newgrad', 'Software Engineer', 2),
    (None, ENTERPRISE, 'software', 'internship', 'Backend Engineer', 2),
    ('junior', FINTECH, 'software', 'newgrad', 'Software Engineer I', 3),
    ('junior', UNKNOWN, 'software', 'newgrad', 'Associate Software Engineer', 3),
    (None, FINTECH, 'software', 'newgrad', 'Software Engineer', 3),
    ('unspecified', FINTECH, 'software', 'newgrad', 'Software Engineer', 3),
    ('mid', FINTECH, 'software', 'newgrad', 'Software Engineer', 3),
    ('new_grad', FINTECH, 'ai_ml', 'newgrad', 'Machine Learning Engineer', 2),
    ('junior', FINTECH, 'ai_ml', 'newgrad', 'Machine Learning Engineer I', 3),
    (None, FINTECH, 'hardware', 'internship', 'Firmware Intern', 3),
    ('new_grad', QUANT, 'software', 'newgrad', 'Quantitative Developer', 1),
    ('new_grad', QUANT, 'quant', 'newgrad', 'Quantitative Developer', 3),
    ('new_grad', QUANT, 'quant', 'newgrad', 'Quantitative Trader', 3),
    ('new_grad', FINTECH, 'unknown', 'newgrad', 'Member of Technical Staff', 3),
])
def test_three_tiers_from_level_direction_and_work(level, company, family, kind, title, expected):
    assert rank(title, family, company, kind, level=level)[0] == expected


@pytest.mark.parametrize('focus', ['frontend', 'retrieval', 'backend', 'agent_backend', 'unknown', None])
def test_software_specialties_stay_together(focus):
    posting = facts(primary_work='software', primary_work_quote='build software', focus=focus)
    assert rank(title='Compiler Engineer', posting=posting)[0] == 1
    assert rank(company=ENTERPRISE, posting=posting)[0] == 2
    assert rank(family='ai_ml', posting=posting)[0] == 2


@pytest.mark.parametrize('family,focus', [('software','ml_systems'), ('ai_ml','applied_ml'), ('ai_ml','unknown')])
def test_ml_engineering_in_both_boards_keeps_research_and_eligibility_separate(family, focus):
    def scored(level='new_grad', kind='newgrad', specialization=focus, **values):
        return rank(level=level, kind=kind, posting=facts(primary_work=family, primary_work_quote='quoted work',
                                                         focus=specialization, **values))[0]
    assert scored() == scored(None, 'internship') == 2
    assert scored(specialization='research') == scored('junior') == scored(min_years=4) == 3
    assert scored(sponsorship='no_sponsorship') == 3


def test_general_titles_earn_a_tie_break_only():
    for title in ('Software Engineer, New Grad', '2027 General Hire', 'SWE Intern', 'Software Development Engineer',
                  'Software Engineering Intern – Summer 2027', 'SDE I'):
        assert general_title(title)
    for title in ('Software Engineer - Graphics', 'Software Engineer, Infra', 'Machine Learning Engineer', 'Intern'):
        assert not general_title(title)
    for company, level, tier in ((FINTECH, 'new_grad', 1), (ENTERPRISE, 'new_grad', 2), (FINTECH, None, 3)):
        score = priority('newgrad', 'Software Engineer', level, 'software', company[1], 0, 0, None)
        assert score.tier == tier and score.general
    assert order(1, 3, True) < order(2, 0, general=True)
    assert order(2, 3, True, general=True) < order(2, 0)


def test_the_target_directions_count_by_their_summed_probability():
    # Chosen outside the targets, but the targets together are most of it.
    spread = direction('enterprise_software', enterprise_software=0.4, fintech_payments=0.35, consumer_internet=0.25)
    assert rank(company=spread)[0] == 1
    # Leaning toward the targets counts, down to TARGET_SHARE itself.
    leaning = direction('traditional_banking', traditional_banking=0.55, fintech_payments=0.45)
    assert rank(company=leaning)[0] == 1
    assert rank(company=direction('enterprise_software', enterprise_software=0.7, consumer_internet=TARGET_SHARE))[0] == 1
    # A company with only a small share in the targets is another direction's company.
    assert rank(company=direction('enterprise_software', enterprise_software=0.8, fintech_payments=0.2))[0] == 2
    # An owner's direction is stored as certain.
    assert rank(company=direction('quant_trading', quant_trading=1.0))[0] == 1


def test_the_judged_family_and_never_the_title_wording_decides_software_work():
    for title in ('Software Engineer', 'Quantitative Developer', 'Machine Learning Engineer', 'Sales Associate'):
        assert rank(title, family='software')[0] == 1
        assert rank(title, family='ai_ml')[0] == 2
        for family in ('quant', 'qa_ops_support', 'hardware', 'unknown'):
            assert rank(title, family=family)[0] == 3
        tier, reasons = rank(title, family='data_engineering')
        assert tier == 3 and reasons == ({'label': '数据工程岗位', 'quote': title},)


def test_ranking_reads_the_judged_level_and_never_the_title_wording():
    for title in ('Senior Staff Principal Lead Engineer', 'Software Engineer, New Grad',
                  'Junior Software Engineer', 'Senior Associate, Software Engineer'):
        assert rank(title, level=None)[0] == 3
        assert rank(title, level='new_grad')[0] == 1
        assert rank(title, level='junior')[0] == 3
        tier, reasons = rank(title, level='senior')
        assert tier == 3 and reasons == ({'label': '标题是高级岗位', 'quote': title},)


def test_posting_evidence_makes_a_role_clearly_early_and_can_change_the_work():
    early = dict(early_career=True, early_career_quote='recent graduates')
    assert rank(level=None)[0] == 3
    assert rank(level=None, posting=facts(**early))[0] == 1
    assert rank(level=None, company=ENTERPRISE, posting=facts(**early))[0] == 2
    assert rank(level='junior', posting=facts(**early))[0] == 1
    assert rank(level=None, posting=facts(**early, primary_work='ai_ml', primary_work_quote='train models'))[0] == 2
    assert rank(level='new_grad', family='unknown', posting=facts(primary_work='software', primary_work_quote='build APIs'))[0] == 1


@pytest.mark.parametrize('posting,label', [
    (facts(sponsorship='no_sponsorship', sponsorship_quote='We do not sponsor visas'), 'JD 写明不担保'),
    (facts(sponsorship='citizen_or_clearance', sponsorship_quote='Must be a US citizen'), 'JD 要求公民身份或安全许可'),
    (facts(min_years=3, min_years_quote='3+ years of professional experience'), '本科路径要求 3 年全职经验'),
    (facts(primary_work='data_engineering', primary_work_quote='build ETL pipelines'), '数据工程岗位'),
    (facts(salary_period='year', salary_min=80000, salary_max=95000, salary_quote='$80,000 - $95,000'), '薪资上限低于 100k'),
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
    assert rank(level='senior', kept=1) == (3, ())


@pytest.mark.parametrize('kind,period,top,expected', [
    ('newgrad', 'year', 100000, 1), ('newgrad', 'hour', 40, 1), ('internship', 'year', 60000, 1), ('newgrad', 'year', 99999, 3),
    ('newgrad', 'month', 9000, 1), ('newgrad', 'month', 8000, 3), ('internship', 'month', 4000, 1),
])
def test_salary_floor_applies_only_to_full_time_annual_ranges(kind, period, top, expected):
    posting = facts(salary_period=period, salary_max=top, salary_quote='pay range')
    assert rank(kind=kind, posting=posting)[0] == expected


def test_a_started_role_keeps_its_tier_and_still_lists_its_cautions():
    posting = facts(sponsorship='no_sponsorship', sponsorship_quote='We do not sponsor visas')
    tier, reasons = rank(posting=posting, started=1)
    assert tier == 1 and reasons[0]['label'] == 'JD 写明不担保'
    assert rank(posting=posting, started=1, kept=1) == (1, ())
    assert rank(level='senior', started=1) == (3, ({'label': '标题是高级岗位', 'quote': 'Software Engineer'},))


def test_facts_from_earlier_extraction_rules_rank_without_their_quotes():
    older = json.dumps({'sponsorship': 'no_sponsorship', 'min_years': 5, 'primary_work': 'data_engineering',
                        'salary_period': 'year', 'salary_max': 50000})
    tier, reasons = rank(posting=older)
    assert tier == 3 and len(reasons) == 4 and reasons[0]['quote'] == ''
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
            ('software','data_engineering','unknown'), (FINTECH,ENTERPRISE,UNJUDGED)):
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
