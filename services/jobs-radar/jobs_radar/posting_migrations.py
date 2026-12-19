"""One-time reconciliation of historical posting keys. Never run during lookup."""
import hashlib
import json
import time

from .comeet_identity import source_variants, remember_source_key
from .oracle_identity import canonical, RAW_PREFIX, TENANT
from .job_duplicates import consolidate


def migrate_oracle(c):
    """Keep existing job and application IDs, and reconcile their sources."""
    name = 'oracle-careers-posting-aliases-v1'
    if c.execute('SELECT 1 FROM schema_migrations WHERE name=?', (name,)).fetchone():
        return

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


def migrate_source_variants(c):
    """Consolidate legacy untouched source variants, retaining existing audits."""
    migration = 'comeet-verified-source-variants-v1'
    if c.execute('SELECT 1 FROM schema_migrations WHERE name=?', (migration,)).fetchone():
        return
    variants = source_variants(c)
    # Record legacy variants like newly encountered ones, so the job index
    # groups them from the alias table.
    for raw in variants:
        remember_source_key(c, raw)
    report = consolidate(c, False, keys=set(variants.values()))
    c.execute('INSERT INTO schema_migrations VALUES(?,?,?)', (migration, time.time(), json.dumps(report)))
