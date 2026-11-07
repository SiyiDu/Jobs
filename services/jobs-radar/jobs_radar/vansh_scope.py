"""Structured vanshb03 scope: the same tracks and age windows as Simplify.

The vanshb03 listings carry no category, so the track comes from the title.
Rows whose title names no software, AI/ML/data or quant work, or that name a
non-target occupation (hardware, IT, product, analyst ...) without one, are
outside the collection boundary. Remaining occupational judgment belongs to
the shared screening policy, not to a growing keyword list here.
"""
import math
import re
from datetime import datetime, timezone

QUANT = re.compile(r'\b(?:quant|quantitative|trading|trader)\b', re.I)
AI_DATA = re.compile(r'\b(?:machine learning|deep learning|AI|ML|artificial intelligence|LLMs?|GenAI|'
                     r'computer vision|NLP|data scien\w*|data engineer\w*|analytics engineer\w*|'
                     r'applied scien\w*|research scien\w*|research engineer\w*)\b', re.I)
SOFTWARE = re.compile(r'\b(?:software|developers?|development engineer\w*|SDE|SWE|back[ -]?end|front[ -]?end|'
                      r'full[ -]?stack|mobile|iOS|android|web|platform|infrastructure|cloud|devops|SRE|'
                      r'site reliability|compiler|forward deployed|programmer|technical staff|computer scien\w*)\b', re.I)
# Only consulted for titles without a software, AI/ML/data or quant term.
OTHER_OCCUPATION = re.compile(r'\b(?:hardware|firmware|embedded|electrical|electronics?|FPGA|ASIC|RTL|VLSI|analog|'
                              r'circuits?|silicon|SoC|DFT|design verification|physical design|mechanical|'
                              r'manufacturing|chemical|civil|product manag\w*|program manag\w*|project manag\w*|'
                              r'APM|analysts?|analytics|marketing|sales|accounting|help ?desk|IT|'
                              r'information technology|technical support|consult\w*)\b', re.I)
TECHNICAL = re.compile(r'\b(?:engineer\w*|research\w*|technology|security|cyber\w*|R&D)\b', re.I)

# The full-time repository's community rows follow Simplify's 120-day expiry.
NEWGRAD_MAX_AGE_DAYS = 120
INTERNSHIP_MAX_AGE_DAYS = 60


def title_category(title):
    if QUANT.search(title):
        return 'Quant'
    if AI_DATA.search(title):
        return 'AI/ML/Data'
    if SOFTWARE.search(title):
        return 'Software'
    if OTHER_OCCUPATION.search(title) or not TECHNICAL.search(title):
        return None
    return 'Software'


def category_in_scope(row, kind, cohort, now):
    """Return the normalized track, or None for a well-formed excluded row."""
    if not isinstance(row, dict) or any(type(row.get(key)) is not bool for key in ('active', 'is_visible')):
        raise ValueError('vanshb03 invalid visibility/status; old snapshot retained')
    if not row['active'] or not row['is_visible']:
        return None
    posted = row.get('date_posted')
    if type(posted) not in (int, float) or not math.isfinite(posted):
        raise ValueError('vanshb03 posting date invalid; old snapshot retained')
    if posted > now:
        return None
    title = row.get('title')
    if not isinstance(title, str):
        raise ValueError('vanshb03 title invalid; old snapshot retained')
    age_days = int((now - posted) // 86400)
    if kind == 'internship':
        season = row.get('season')
        if not isinstance(season, str):
            raise ValueError('vanshb03 internship season invalid; old snapshot retained')
        # The repository is cohort-named; mirror Simplify's summer season start.
        earliest = datetime(cohort - 1, 5, 1, 7, tzinfo=timezone.utc).timestamp()
        if season != 'Summer' or posted <= earliest or age_days >= INTERNSHIP_MAX_AGE_DAYS:
            return None
    elif kind == 'newgrad':
        if age_days > NEWGRAD_MAX_AGE_DAYS:
            return None
    else:
        raise ValueError('Unsupported vanshb03 kind')
    return title_category(title)
