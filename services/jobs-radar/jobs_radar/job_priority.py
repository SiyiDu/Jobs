"""Rank open roles from the title's judged level, company choice and cited posting facts.

Ranking never deletes. A role the owner kept is ranked without any caution.
A role already started keeps its place and still lists its cautions.
"""
import json
import re
from functools import lru_cache

from .title_levels import EARLY as EARLY_LEVELS, SENIOR as SENIOR_LEVEL

NOT_RECOMMENDED = 4
# Annual US dollars. Applies to full-time roles whose posting states a range.
SALARY_FLOOR = 100_000
# Full-time experience a bachelor's candidate can be asked for and still apply.
MAX_YEARS = 2
ANNUAL = {'year': 1, 'month': 12}

ENGINEER = re.compile(r'\b(?:engineer(?:ing)?|developer|swe|software)\b', re.I)


def parse(facts_text):
    return json.loads(facts_text) if facts_text else {}


def early_title(kind, level):
    return kind == 'internship' or level in EARLY_LEVELS


def cautions(kind, title, level, family, facts):
    found = []
    # Facts stored under earlier extraction rules may lack a field.
    def add(label, quote): found.append({'label': label, 'quote': quote or ''})
    sponsorship = facts.get('sponsorship')
    if sponsorship == 'no_sponsorship': add('JD 写明不担保', facts.get('sponsorship_quote'))
    if sponsorship == 'citizen_or_clearance': add('JD 要求公民身份或安全许可', facts.get('sponsorship_quote'))
    years = facts.get('min_years')
    if kind == 'newgrad' and years is not None and years > MAX_YEARS:
        add(f'本科路径要求 {years} 年全职经验', facts.get('min_years_quote'))
    if level == SENIOR_LEVEL and kind != 'internship': add('标题是高级岗位', title)
    if family == 'data_engineering': add('数据工程岗位', facts.get('primary_work_quote') or title)
    top, periods = facts.get('salary_max'), ANNUAL.get(facts.get('salary_period'))
    if kind == 'newgrad' and periods and top is not None and top * periods < SALARY_FLOOR:
        add(f'薪资上限低于 {SALARY_FLOOR // 1000}k', facts.get('salary_quote'))
    return found


@lru_cache(maxsize=20000)
def priority(kind, title, level, role_family, company_selected, kept, started, facts_text):
    """Return (tier, reasons): 1 best, 3 weakest, 4 not recommended. `level` is the
    title's judged level, or None when it has not been judged with confidence."""
    facts = parse(facts_text)
    work = facts.get('primary_work')
    family = work if work and work != 'unknown' else role_family
    if family == 'quant' and ENGINEER.search(title): family = 'software'
    found = () if kept else tuple(cautions(kind, title, level, family, facts))
    if found and not started: return NOT_RECOMMENDED, found
    early = early_title(kind, level) or bool(facts.get('early_career'))
    if not early or family in {'ai_ml', 'hardware', 'qa_ops_support'}: return 3, found
    return (1 if company_selected and family == 'software' else 2), found


def tier(*fields):
    return priority(*fields)[0]


def salary(facts_text):
    facts = parse(facts_text)
    if facts.get('salary_period') not in {'year', 'month', 'hour'}: return None
    return {'min': facts.get('salary_min'), 'max': facts.get('salary_max'), 'period': facts['salary_period']}
