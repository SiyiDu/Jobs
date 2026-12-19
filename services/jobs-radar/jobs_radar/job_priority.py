"""One waiting list. Priority affects order only, never membership."""
import json
from functools import lru_cache
from typing import NamedTuple

from . import company_directions
from .intern_companies import normalize_company
from .title_levels import EARLY as EARLY_LEVELS, SENIOR as SENIOR_LEVEL

# Full-time experience a bachelor's candidate can be asked for and still apply.
MAX_YEARS = 2
RECENT_DAYS = 30
CROWDED_COMPANY = 3
TIER_WIDTH = 8  # Three binary tie-breaks.

# Posting sponsorship facts that are cautions, with their labels.
SPONSORSHIP_CAUTIONS = {'no_sponsorship': 'JD 写明不担保', 'citizen_or_clearance': 'JD 要求公民身份或安全许可'}


@lru_cache(maxsize=256)
def parse(facts_text):
    return json.loads(facts_text) if facts_text else {}


def campus(kind, level, facts):
    if kind == 'internship' or level in EARLY_LEVELS:
        return True
    if level == 'mid' and facts.get('min_years'):
        return False
    return facts.get('early_career', False)


def cautions(kind, title, level, facts):
    found = []
    # Facts stored under earlier extraction rules may lack a field.
    def add(label, quote): found.append({'label': label, 'quote': quote or ''})
    sponsorship = facts.get('sponsorship')
    if sponsorship in SPONSORSHIP_CAUTIONS: add(SPONSORSHIP_CAUTIONS[sponsorship], facts.get('sponsorship_quote'))
    years = facts.get('min_years')
    if kind == 'newgrad' and years is not None and years > MAX_YEARS:
        add(f'本科路径要求 {years} 年全职经验', facts.get('min_years_quote'))
    if level == SENIOR_LEVEL and kind != 'internship': add('标题是高级岗位', title)
    return found


class Priority(NamedTuple):
    tier: int
    reasons: tuple
    reason: str
    family: str
    development: str

    @property
    def general(self):
        return self.development == 'general'


@lru_cache(maxsize=20000)
def priority(kind, title, level, role_family, direction, kept, started, facts_text, development=None):
    facts = parse(facts_text)
    work = facts.get('primary_work')
    family = work if work and work != 'unknown' else role_family
    research = facts.get('primary_work_quote') and facts.get('focus') == 'research'
    if research:
        development = 'other'
    elif development in ('general', 'specialized'):
        family = 'software'
    track = development if development in ('adjacent', 'other') else family
    found = () if kept else tuple(cautions(kind, title, level, facts))

    def result(tier, reason):
        return Priority(tier, found, reason, family, development or 'unknown')

    if found and not started:
        return result(3, found[0]['label'])
    if research:
        return result(3, '研究为主')
    if track in ('ai_ml', 'data_engineering', 'adjacent'):
        return result(2, '机器学习或数据工程')
    if not track or track == 'unknown':
        return result(2, '岗位方向待确认')
    if track != 'software':
        return result(3, '其他工作方向')
    if not campus(kind, level, facts):
        return result(2, '尚无应届或实习依据')
    if development == 'general':
        return result(1, '校招通用开发')
    if direction in company_directions.TARGETS:
        return result(1, '重点行业校招开发')
    return result(2, '其他软件开发')


def ranking(row, started):
    rank = priority(row['kind'], row['title'], row['title_level'], row['role_family'],
                    row['company_direction'], row['manual_keep'], started, row['job_facts'], row['development_scope'])
    return dict(tier=rank.tier, tier_reasons=list(rank.reasons), rank_reason=rank.reason,
                primary_work=rank.family, general_hire=rank.general, analysis=row['analysis'],
                development_scope=rank.development, hiring_scope=row['hiring_scope'] or 'unknown')


def order(tier, recent, no_h1b=False, general=False):
    """Lexicographic order for SQLite: tier, general development, H-1B history, crowding."""
    return tier * TIER_WIDTH + 4 * (not general) + 2 * no_h1b + (recent >= CROWDED_COMPANY)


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
