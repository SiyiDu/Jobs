"""The kind of work a job title names, judged once for each title.

Use stored judgments for all source titles. Software wins at any confidence.
Otherwise use a single confident family, or ML if no confident judgment is
available. Conflicting confident judgments stay unknown. Deep review and
quoted posting facts refine these judgments on the board.
"""
import hashlib
import json

from . import decisions
from .luna_screening import MODEL
from .role_families import DESCRIPTIONS

JUDGMENT = 'role_family'
# Low confidence alone should not bury software and ML engineering roles.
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
            WHEN max(tf.confidence)<{THRESHOLD} AND max(tf.choice='ai_ml') THEN 'ai_ml'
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
    return decisions.read_pending(store, client, max_batches, lambda: undecided(store, batch_size),
                                  decide, JUDGMENT, POLICY, before_write)
