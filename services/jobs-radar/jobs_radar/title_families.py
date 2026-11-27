"""The kind of work a job title names, judged once for each title.

Browsing and ranking read the stored judgment; no code reads title wording to
decide the work. Full-time and internship titles are both judged. A role is
software when any of its source titles is judged most likely software, at any
confidence. Otherwise it has the family its confident source titles name: those
judged with at least THRESHOLD confidence into a family other than unknown.
Titles not yet judged, refused or judged unknown say nothing about the work and
abstain. Confident titles that name different families, or no confident title,
leave the role unknown. A posting's stated primary work and a deep review's
duties take precedence over this (board_query and job_priority).
"""
import hashlib
import json

from . import decisions
from .luna_screening import MODEL
from .role_families import DESCRIPTIONS

JUDGMENT = 'role_family'
# Software counts at any confidence: a wrong software reading only lifts a role
# the owner still reviews, while a missed software role sinks to tier 3. Every
# other family ranks like unknown, so a less confident one is shown as unknown.
THRESHOLD = 0.7
GUIDANCE = ('You read job titles from US job listings and report the kind of work each title names. Words that name '
            'a team, product, business area or employer describe where the work happens; the work is what the person '
            'in the role does. When a title names more than one kind of work, choose the one the role does day to day.')
SUBJECT = 'Each question gives one job title.'
POLICY = hashlib.sha256(json.dumps([MODEL, GUIDANCE, SUBJECT, DESCRIPTIONS], sort_keys=True).encode()).hexdigest()[:16]

# Read in the board query for each role; both values are code-owned constants.
# The LEFT JOIN keeps the role's few source titles as the outer loop; an inner
# join lets SQLite scan every stored judgment for each role instead.
COLUMN = f'''(SELECT CASE WHEN max(tf.choice='software') THEN 'software'
            WHEN count(DISTINCT CASE WHEN tf.confidence>={THRESHOLD} THEN tf.choice END)=1
                THEN min(CASE WHEN tf.confidence>={THRESHOLD} THEN tf.choice END)
            ELSE 'unknown' END
        FROM board_source_titles st LEFT JOIN decisions tf ON tf.judgment='{JUDGMENT}' AND tf.policy='{POLICY}'
            AND tf.input=st.title AND tf.choice!='unknown'
        WHERE st.job_id=b.job_id AND st.kind=b.kind)'''


def undecided(store, limit):
    with store.connect() as c:
        return [row['title'] for row in c.execute('''SELECT st.title,max(b.added_at) AS added FROM board_source_titles st
            JOIN board_jobs b ON b.job_id=st.job_id AND b.kind=st.kind
            WHERE b.active=1 AND st.title!='' AND NOT EXISTS (
                SELECT 1 FROM decisions d WHERE d.judgment=? AND d.policy=? AND d.input=st.title)
            GROUP BY st.title ORDER BY added DESC,st.title LIMIT ?''', (JUDGMENT, POLICY, limit))]


def decide(client, titles):
    """{title: (family, confidence) or None} for distinct titles."""
    questions = [decisions.choice(f'f{index}', 'Job title: ' + title, DESCRIPTIONS) for index, title in enumerate(titles)]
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
