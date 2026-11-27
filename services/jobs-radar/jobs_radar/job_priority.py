"""Rank open roles in three tiers from the title's judged level, the company's
judged direction and cited posting facts. Full-time and internship roles share
the rules.

Software work is the posting's stated primary work, else the role's judged
family; ranking never reads title wording.

- Tier 1: a clearly early-career software role at a company in, or leaning toward,
  a target direction.
- Tier 2: a clearly early-career software role at any other company.
- Tier 3: every other role kept on the board, junior titles among them: no
  junior, associate or level I title answered a past application.

A caution moves a role to tier 3 and is shown with its quote. Ranking never
deletes. A role the owner kept is ranked without any caution. A role already
started keeps its place and still lists its cautions. Within a tier, roles at a
company without an approved H-1B petition in recent years come last, and within
each part roles at a company with CROWDED_COMPANY or more applications in the
last RECENT_DAYS come last.
"""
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


@lru_cache(maxsize=20000)
def priority(kind, title, level, role_family, direction, direction_probabilities, kept, started, facts_text):
    """Return (tier, reasons). `level` is the title's judged level as the board
    query reads it (title_levels.COLUMN), or None; `role_family` is the role's work from
    a deep review's duties or its judged titles, or unknown; `direction` and its
    probabilities are the company's stored judgment, or None. The posting's
    stated primary work comes first. `title` is only quoted as a reason."""
    facts = parse(facts_text)
    work = facts.get('primary_work')
    family = work if work and work != 'unknown' else role_family
    found = () if kept else tuple(cautions(kind, title, level, family, facts))
    if found and not started: return 3, found
    if family != 'software': return 3, found
    if early_title(kind, level) or facts.get('early_career'):
        return (1 if company_directions.is_target(direction_probabilities) else 2), found
    return 3, found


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
