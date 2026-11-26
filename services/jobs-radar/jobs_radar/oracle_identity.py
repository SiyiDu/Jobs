"""Oracle Careers jobsearch URLs that share Oracle's own recruiting tenant."""
import hashlib
import json
import re
import time


CAREERS = 'careers.oracle.com'
TENANT = 'eeho.fa.us2.oraclecloud.com'
RAW_PREFIX = '["careers.oracle.com","exact",'
POSTING = re.compile(r'^/?[a-z]{2}(?:[-_][a-z]{2})?/sites/jobsearch/job/([0-9]+)(?:/apply(?:/[a-z0-9_-]+)*)?/?$', re.I)


def canonical(key):
    if not key or not key.startswith(RAW_PREFIX):
        return None
    _, _, path, _, fragment = json.loads(key)
    # /jobs/#en/... is the previous frontend. The current site uses the path.
    route = fragment if path == '/jobs' else path if not fragment else ''
    match = POSTING.fullmatch(route)
    if match:
        return json.dumps([TENANT, 'oracle', match[1]], separators=(',', ':'))
    return None


def migrate(c):
    """Keep existing job and application IDs, and reconcile their sources."""
    name = 'oracle-careers-posting-aliases-v1'
    if c.execute('SELECT 1 FROM schema_migrations WHERE name=?', (name,)).fetchone():
        return
    from .job_duplicates import consolidate

    prefix = RAW_PREFIX + '%'
    aliases = c.execute('SELECT job_key FROM jobs WHERE job_key LIKE ? UNION '
                        'SELECT job_key FROM applications WHERE job_key LIKE ?', (prefix, prefix))
    keys = set()
    now = time.time()
    for raw, in aliases:
        target = canonical(raw)
        if not target:
            continue
        # The public portal's <base> declares this FA origin and site number.
        requisition = json.loads(target)[2]
        url = f'https://{TENANT}/hcmUI/CandidateExperience/en/sites/CX_45001/job/{requisition}'
        digest = hashlib.sha256((raw + target).encode()).hexdigest()
        c.execute('INSERT OR IGNORE INTO official_posting_aliases VALUES(?,?,?,?,?)',
                  (raw, target, url, digest, now))
        keys.add(target)
    report = consolidate(c, False, keys=keys) if keys else {}
    c.execute('INSERT INTO schema_migrations VALUES(?,?,?)', (name, now, json.dumps(report)))
