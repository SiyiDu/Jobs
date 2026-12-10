"""Positive application facts for the current employer; absence is never a No."""
import json
from .answer_context import company_key
from .job_match import job_key


def read(store, context):
    company = context.get('companyKey')
    if not company:
        return []
    with store.connect(read_only=True) as c:
        rows = c.execute('''SELECT a.application_id,a.confirmed_at,a.record,j.job_key
            FROM applications a JOIN jobs j ON j.id=a.job_id
            WHERE a.confirmed_at IS NOT NULL AND a.deleted=0 ORDER BY a.confirmed_at DESC''').fetchall()
    facts = []
    for row in rows:
        record = json.loads(row['record']) if row['record'] else {}
        key = row['job_key'] or job_key(record.get('jobLink', ''))
        if company_key(key) != company:
            continue
        facts.append({'applicationId': row['application_id'], 'jobKey': key,
                      'confirmedAt': row['confirmed_at'], 'title': record.get('jobTitle', ''),
                      'previouslyApplied': True})
    return facts
