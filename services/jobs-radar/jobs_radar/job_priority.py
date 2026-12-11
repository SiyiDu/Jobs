"""Two views of the same board. Only quoted duties refine a role's family.
A preference never removes a role or overrides an unstarted role's cautions."""
import json
from functools import lru_cache

from . import company_directions
from .intern_companies import normalize_company
from .title_levels import EARLY as EARLY_LEVELS, SENIOR as SENIOR_LEVEL

# Annual US dollars. Applies to full-time roles whose posting states a range.
SALARY_FLOOR = 100_000
# Full-time experience a bachelor's candidate can be asked for and still apply.
MAX_YEARS = 2
ANNUAL = {'year': 1, 'month': 12}
RECENT_DAYS = 30
CROWDED_COMPANY = 3

# Posting sponsorship facts that are cautions, with their labels.
SPONSORSHIP_CAUTIONS = {'no_sponsorship': 'JD 写明不担保', 'citizen_or_clearance': 'JD 要求公民身份或安全许可'}


@lru_cache(maxsize=256)
def parse(facts_text):
    return json.loads(facts_text) if facts_text else {}


def early_title(kind, level):
    return kind == 'internship' or level in EARLY_LEVELS


def cautions(kind, title, level, family, facts):
    found = []
    # Facts stored under earlier extraction rules may lack a field.
    def add(label, quote): found.append({'label': label, 'quote': quote or ''})
    sponsorship = facts.get('sponsorship')
    if sponsorship in SPONSORSHIP_CAUTIONS: add(SPONSORSHIP_CAUTIONS[sponsorship], facts.get('sponsorship_quote'))
    years = facts.get('min_years')
    if kind == 'newgrad' and years is not None and years > MAX_YEARS:
        add(f'本科路径要求 {years} 年全职经验', facts.get('min_years_quote'))
    if level == SENIOR_LEVEL and kind != 'internship': add('标题是高级岗位', title)
    if family == 'data_engineering': add('数据工程岗位', facts.get('primary_work_quote') or title)
    top, periods = facts.get('salary_max'), ANNUAL.get(facts.get('salary_period'))
    if kind == 'newgrad' and periods and top is not None and top * periods < SALARY_FLOOR:
        add(f'薪资上限低于 {SALARY_FLOOR // 1000}k', facts.get('salary_quote'))
    return found


# Use the existing duties quote for both the broad family and its specialization.
FOCUS = {'ml_systems': '训练或推理系统', 'agent_backend': '智能体后端', 'backend': '后端或平台工程',
         'applied_ml': '应用机器学习', 'frontend': '前端为主', 'retrieval': '检索为主', 'research': '研究为主'}


@lru_cache(maxsize=20000)
def _rank(kind, title, level, role_family, direction, probabilities, kept, started, facts_text):
    facts = parse(facts_text)
    work = facts.get('primary_work')
    family = work if work and work != 'unknown' else role_family
    found = () if kept else tuple(cautions(kind, title, level, family, facts))
    early = early_title(kind, level) or facts.get('early_career')
    focus = facts.get('focus') if work in ('ai_ml', 'software') and facts.get('primary_work_quote') else None
    classic = 3
    if found and not started:
        fit, reason = 3, found[0]['label']
    elif not early:
        fit, reason = 3, '尚无应届或实习依据'
    elif family not in ('software', 'ai_ml'):
        fit, reason = 3, '职责待确认' if family == 'unknown' else '非软件或机器学习方向'
    else:
        if family == 'software':
            classic = 1 if company_directions.is_target(probabilities) else 2
        if focus in ('ml_systems', 'agent_backend', 'backend'):
            fit = 1
        elif focus in ('frontend', 'retrieval', 'research'):
            fit = 3
        else:
            fit = 2
        reason = FOCUS.get(focus, '机器学习方向待细分' if family == 'ai_ml' else '通用软件开发')
    return classic, found, fit, reason, family


def priority(*args):
    return _rank(*args)[:2]


def fit_tier(*args):
    return _rank(*args)[2]


def comparison(row, started):
    classic, reasons, fit, reason, family = _rank(
        row['kind'], row['title'], row['title_level'], row['role_family'], row['company_direction'],
        row['direction_probabilities'], row['manual_keep'], started, row['job_facts'])
    return dict(classic_tier=classic, fit_tier=fit, fit_reason=reason, primary_work=family,
                tier_reasons=list(reasons), analysis=row['analysis'])


def order(tier, recent, no_h1b=False):
    """Sort key: tier, then roles at a company without an approved H-1B petition
    (h1b_records) last, and within each, roles at a crowded company last."""
    return tier * 4 + (2 if no_h1b else 0) + (1 if recent >= CROWDED_COMPANY else 0)


def recent_by_company(c, now):
    """{company key: applications recorded in the last RECENT_DAYS}. An application
    counts for the company named on its record and for its board job's company."""
    keys = {}
    for row in c.execute('''SELECT a.application_id,json_extract(a.record,'$.companyName') AS company,b.company_key
            FROM applications a LEFT JOIN board_jobs b ON b.job_id=a.job_id
            WHERE a.record IS NOT NULL AND a.deleted=0 AND unixepoch(json_extract(a.record,'$.date'))>=?''',
            (now - RECENT_DAYS * 86400,)):
        keys.setdefault(row['application_id'], set()).update({normalize_company(row['company']), row['company_key'] or ''})
    counts = {}
    for names in keys.values():
        for key in names - {''}: counts[key] = counts.get(key, 0) + 1
    return counts


def salary(facts_text):
    facts = parse(facts_text)
    if facts.get('salary_period') not in {'year', 'month', 'hour'}: return None
    return {'min': facts.get('salary_min'), 'max': facts.get('salary_max'), 'period': facts['salary_period']}
