"""The level a full-time job title names, judged once for each title.

Ranking reads the stored level; it never reads title wording. A title not yet
judged has no level. An early-career level (intern, new_grad) counts at any
confidence: a wrong one only lifts a role the owner still reviews, while a missed
one sinks a good role to tier 3. Every other level, the senior caution among
them, counts at THRESHOLD or above. Titles that address new graduates and junior
titles are separate levels: only the first is early-career evidence.
"""
import hashlib
import json

from . import decisions
from .luna_screening import MODEL

JUDGMENT = 'title_level'
# Below this confidence a title other than an early-career one is ranked as having no level.
THRESHOLD = 0.9
EARLY = {'intern', 'new_grad'}
JUNIOR = 'junior'
SENIOR = 'senior'
LEVELS = {
    'intern': 'An internship, co-op or other placement for current students.',
    'new_grad': 'A role the title addresses to new or recent graduates: new grad, new college grad, recent graduate, '
                'university or campus hire, early career, entry-level, or a graduating class or graduation year. '
                'This includes titles that also name junior or level I.',
    'junior': 'A junior role whose title names junior, Jr., associate, or level I or 1.',
    'mid': 'A role above junior and below senior, such as level II, III, 2 or 3.',
    'senior': 'A senior role or above: senior, staff, principal, lead, architect, manager or director.',
    'unspecified': 'The title names no level.',
}
GUIDANCE = ('You read job titles from US job listings and report the seniority level each title itself names. '
            'Words that belong to a team, product, program or location name are part of that name, not a level. '
            'When a title covers several levels, choose the lowest level it covers.')
SUBJECT = 'Each question gives one job title.'
POLICY = hashlib.sha256(json.dumps([MODEL, GUIDANCE, SUBJECT, LEVELS], sort_keys=True).encode()).hexdigest()[:16]

# Joined into the board query; both values are code-owned constants.
JOIN = f"LEFT JOIN decisions tl ON tl.judgment='{JUDGMENT}' AND tl.policy='{POLICY}' AND tl.input=b.title"
COLUMN = (f"CASE WHEN tl.confidence>={THRESHOLD} OR tl.choice IN ({','.join(repr(level) for level in sorted(EARLY))}) "
          'THEN tl.choice END AS title_level')


def undecided(store, limit):
    with store.connect() as c:
        return [row['title'] for row in c.execute('''SELECT b.title,max(b.added_at) AS added FROM board_jobs b
            WHERE b.active=1 AND b.kind='newgrad' AND b.title!='' AND NOT EXISTS (
                SELECT 1 FROM decisions d WHERE d.judgment=? AND d.policy=? AND d.input=b.title)
            GROUP BY b.title ORDER BY added DESC,b.title LIMIT ?''', (JUDGMENT, POLICY, limit))]


def decide(client, titles):
    """{title: (level, confidence) or None} for distinct titles."""
    questions = [decisions.choice(f't{index}', 'Job title: ' + title, LEVELS) for index, title in enumerate(titles)]
    return dict(zip(titles, decisions.ask(client, GUIDANCE, SUBJECT, questions)))


def read(store, client, max_batches, batch_size=100, before_write=None):
    """Judge titles not yet judged under the current policy; return how many."""
    decided = 0
    for _ in range(max_batches):
        titles = undecided(store, batch_size)
        if not titles: break
        answers = decide(client, titles)
        with store.connect(True) as c:
            if before_write: before_write(c)
            decisions.remember(c, JUDGMENT, POLICY, answers)
        decided += len(titles)
    return decided
