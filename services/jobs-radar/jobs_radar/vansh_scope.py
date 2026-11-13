"""Structured vanshb03 scope: Simplify's age windows and summer season.

The vanshb03 listings carry no category, so collection reads only structured
fields: status, visibility, posting date and season. Every titled row inside
them is collected; initial screening judges the kind of work from the title,
like any other source's role, and the title family judgment ranks it.
"""
import math
from datetime import datetime, timezone

# The full-time repository's community rows follow Simplify's 120-day expiry.
NEWGRAD_MAX_AGE_DAYS = 120
INTERNSHIP_MAX_AGE_DAYS = 60


def in_scope(row, kind, cohort, now):
    """Whether a well-formed row is inside the collection window."""
    if not isinstance(row, dict) or any(type(row.get(key)) is not bool for key in ('active', 'is_visible')):
        raise ValueError('vanshb03 invalid visibility/status; old snapshot retained')
    if not row['active'] or not row['is_visible']:
        return False
    posted = row.get('date_posted')
    if type(posted) not in (int, float) or not math.isfinite(posted):
        raise ValueError('vanshb03 posting date invalid; old snapshot retained')
    if posted > now:
        return False
    title = row.get('title')
    if not isinstance(title, str):
        raise ValueError('vanshb03 title invalid; old snapshot retained')
    if not title.strip():
        return False
    age_days = int((now - posted) // 86400)
    if kind == 'internship':
        season = row.get('season')
        if not isinstance(season, str):
            raise ValueError('vanshb03 internship season invalid; old snapshot retained')
        # The repository is cohort-named; mirror Simplify's summer season start.
        earliest = datetime(cohort - 1, 5, 1, 7, tzinfo=timezone.utc).timestamp()
        return season == 'Summer' and posted > earliest and age_days < INTERNSHIP_MAX_AGE_DAYS
    if kind == 'newgrad':
        return age_days <= NEWGRAD_MAX_AGE_DAYS
    raise ValueError('Unsupported vanshb03 kind')
