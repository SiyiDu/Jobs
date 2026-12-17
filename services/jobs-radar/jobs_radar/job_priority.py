"""One waiting list. Priority affects order only, never membership."""
import json
from functools import lru_cache
from typing import NamedTuple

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
TIER_WIDTH = 8  # Three binary tie-breaks.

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


# A general title earns a tie-break only. Unrecognized wording never changes a tier.
GENERAL_WORDS = set("""software developer development engineer engineering swe sde programmer general generalist hire
    new grad newgrad graduate graduates university campus college early career entry level junior associate i intern internship
    summer fall winter spring co op program us usa united states""".split())


def general_title(title):
    words = ''.join(ch if ch.isalpha() else ' ' for ch in title.casefold()).split()
    if ' general hire ' in ' ' + ' '.join(words) + ' ':
        return True
    roles = {'software', 'swe', 'sde', 'developer', 'programmer', 'generalist'}
    return GENERAL_WORDS.issuperset(words) and not roles.isdisjoint(words)


class Priority(NamedTuple):
    tier: int
    reasons: tuple
    reason: str
    family: str
    general: bool


@lru_cache(maxsize=20000)
def priority(kind, title, level, role_family, probabilities, kept, started, facts_text):
    facts = parse(facts_text)
    work = facts.get('primary_work')
    family = work if work and work != 'unknown' else role_family
    found = () if kept else tuple(cautions(kind, title, level, family, facts))
    focus = facts.get('focus') if facts.get('primary_work_quote') else None
    ml = 'ai_ml' in (role_family, family) or focus in ('ml_systems', 'applied_ml')
    general = family == 'software' and not ml and focus != 'research' and general_title(title)
    if found and not started:
        return Priority(3, found, found[0]['label'], family, general)
    if not (early_title(kind, level) or facts.get('early_career')):
        return Priority(3, found, '尚无应届或实习依据', family, general)
    if family not in ('software', 'ai_ml'):
        reason = '岗位方向待确认' if family == 'unknown' else '非软件或机器学习方向'
        return Priority(3, found, reason, family, False)
    if focus == 'research':
        return Priority(3, found, '研究为主', family, False)
    if ml:
        return Priority(2, found, '机器学习工程', family, False)
    target = company_directions.is_target(probabilities)
    return Priority(1 if target else 2, found, '重点行业软件岗' if target else '软件开发', family, general)


def ranking(row, started):
    rank = priority(row['kind'], row['title'], row['title_level'], row['role_family'],
                    row['direction_probabilities'], row['manual_keep'], started, row['job_facts'])
    return dict(tier=rank.tier, tier_reasons=list(rank.reasons), rank_reason=rank.reason,
                primary_work=rank.family, general_hire=rank.general, analysis=row['analysis'])


def order(tier, recent, no_h1b=False, general=False):
    """Lexicographic order for SQLite: tier, general hire, H-1B history, crowding."""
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
