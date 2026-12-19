"""Separate durable applicant state from optional catalogue bindings.

A listing can reference submission evidence without its own record. External
records keep a standalone lookup key for clients using the job-shaped API.
Attaching a listing changes only that lookup. The ledger and its events keep
their original identities. All schema changes run in the caller's transaction.
"""
import time

VERSION = 'independent-application-ledger-v1'
# Defaults are shared by the empty-listing projection and compatibility writes.
FIELDS = {
    'status': ('TEXT', "'not_started'"), 'version': ('INTEGER', '0'),
    'detail': ('TEXT', "''"), 'evidence': ('TEXT', "'[]'"), 'owner_run_id': ('TEXT', 'NULL'),
    'application_id': ('TEXT UNIQUE', 'NULL'), 'record': ('TEXT', 'NULL'),
    'progress': ('TEXT', 'NULL'), 'record_version': ('INTEGER', '0'), 'deleted': ('INTEGER', '0'),
    'attempted_at': ('REAL', 'NULL'), 'confirmed_at': ('REAL', 'NULL'),
    'submission_error': ('TEXT', 'NULL'), 'ranking_snapshot': ('TEXT', 'NULL'),
}


def migrate(c):
    if c.execute('SELECT 1 FROM schema_migrations WHERE name=?', (VERSION,)).fetchone():
        return
    columns = [r[1] for r in c.execute('PRAGMA table_info(applications)')]
    if set(columns) != {'job_id', 'job_key', 'updated', *FIELDS}:
        raise ValueError('Unexpected application columns; cannot split this database')
    declarations = ','.join(f'{name} {kind}' for name, (kind, _) in FIELDS.items())
    c.execute(f'CREATE TABLE application_ledger(entry_id TEXT PRIMARY KEY NOT NULL,{declarations})')
    c.execute('''CREATE TABLE application_links(job_id TEXT PRIMARY KEY NOT NULL, job_key TEXT,
                 updated REAL, entry_id TEXT UNIQUE REFERENCES application_ledger(entry_id) DEFERRABLE INITIALLY DEFERRED,
                 submission_source TEXT REFERENCES application_ledger(entry_id) ON DELETE SET NULL)''')
    c.execute('CREATE INDEX application_link_posting ON application_links(job_key)')
    c.execute('CREATE INDEX application_link_submission ON application_links(submission_source) WHERE submission_source IS NOT NULL')
    c.execute('CREATE INDEX ledger_record_status ON application_ledger(status) WHERE record IS NOT NULL AND deleted=0')
    fields = ','.join(FIELDS)
    # Keep every legacy value, including explicit NULLs in old databases.
    touched = ' OR '.join(f'{name} IS NOT {default}' for name, (_, default) in FIELDS.items())
    c.execute(f'''INSERT INTO application_links(job_id,job_key,updated,entry_id) SELECT job_id,job_key,updated,
                  CASE WHEN {touched} THEN lower(hex(randomblob(16))) END FROM applications''')
    c.execute(f'''INSERT INTO application_ledger SELECT l.entry_id,{fields}
                  FROM applications a JOIN application_links l USING(job_id) WHERE l.entry_id IS NOT NULL''')
    c.execute('ALTER TABLE applications RENAME TO application_storage_v2')
    # A verified second listing may display the same submission without
    # acquiring its own private record, resume, progress or undo snapshot.
    shared = {'status','version','detail','evidence','attempted_at','confirmed_at','submission_error'}
    projection = {}
    for name, (_, default) in FIELDS.items():
        if name in shared:
            projection[name] = (f'CASE WHEN l.entry_id IS NOT NULL THEN p.{name} '
                                f'WHEN l.submission_source IS NOT NULL THEN s.{name} ELSE {default} END')
        elif default == 'NULL':
            # A lookup by application_id can use the ledger's unique index.
            projection[name] = f'p.{name}'
        else:
            projection[name] = f'CASE WHEN l.entry_id IS NULL THEN {default} ELSE p.{name} END'
    projection.update(job_id='l.job_id', job_key='l.job_key', updated='l.updated')
    select = ','.join(f'{projection[name]} AS {name}' for name in columns)
    c.execute(f'''CREATE VIEW applications AS SELECT {select} FROM application_links l
                  LEFT JOIN application_ledger p ON p.entry_id=l.entry_id
                  LEFT JOIN application_ledger s ON s.entry_id=l.submission_source''')
    equal = ' AND '.join(f'a.{name} IS b.{name}' for name in columns)
    if c.execute(f'''SELECT 1 FROM application_storage_v2 a LEFT JOIN applications b USING(job_id)
                     WHERE NOT ({equal}) LIMIT 1''').fetchone():
        raise ValueError('Application ledger migration did not preserve every row')
    c.execute('DROP TABLE application_storage_v2')

    # Legacy SQL callers operate on a single joined row; updates remain atomic
    # with the calling operation, its optimistic version check and its history.
    new_values = {name: f'NEW.{name}' for name in FIELDS}
    insert_values = {name: value if FIELDS[name][1] == 'NULL' else f'coalesce({value},{FIELDS[name][1]})'
                     for name, value in new_values.items()}

    def needs_entry(values):
        return ' OR '.join(f'{value} IS NOT {FIELDS[name][1]}' for name, value in values.items())

    def write_ledger(values, *, inserted=False):
        changed = ' AND changes()=1' if inserted else ''
        assignments = ','.join(f'{name}=excluded.{name}' for name in FIELDS)
        return f'''INSERT INTO application_ledger(entry_id,{fields})
                   SELECT entry_id,{','.join(values.values())} FROM application_links
                   WHERE job_id=NEW.job_id AND entry_id IS NOT NULL{changed}
                   ON CONFLICT(entry_id) DO UPDATE SET {assignments};'''

    c.execute(f'''CREATE TRIGGER application_insert INSTEAD OF INSERT ON applications BEGIN
                INSERT INTO application_links(job_id,job_key,updated,entry_id)
                VALUES(NEW.job_id,NEW.job_key,NEW.updated,
                       CASE WHEN {needs_entry(insert_values)} THEN lower(hex(randomblob(16))) END);
                {write_ledger(insert_values, inserted=True)} END''')
    edited = ' OR '.join(f'NEW.{name} IS NOT OLD.{name}' for name in FIELDS)
    c.execute(f'''CREATE TRIGGER application_update INSTEAD OF UPDATE ON applications BEGIN
                UPDATE application_links SET job_id=NEW.job_id,job_key=NEW.job_key,updated=NEW.updated,
                  submission_source=CASE WHEN ({edited}) THEN NULL ELSE submission_source END,
                  entry_id=CASE WHEN entry_id IS NULL AND ({edited}) AND ({needs_entry(new_values)})
                                THEN lower(hex(randomblob(16))) ELSE entry_id END WHERE job_id=OLD.job_id;
                {write_ledger(new_values)} END''')
    c.execute('''CREATE TRIGGER application_delete INSTEAD OF DELETE ON applications BEGIN
                DELETE FROM application_ledger WHERE entry_id=(SELECT entry_id FROM application_links WHERE job_id=OLD.job_id);
                DELETE FROM application_links WHERE job_id=OLD.job_id; END''')
    # Purging a listing detaches any private data. An unused listing has no
    # private record. History is keyed by application_id at the time of writing.
    c.execute('''CREATE TRIGGER detach_application AFTER DELETE ON jobs BEGIN
                DELETE FROM application_links WHERE job_id=OLD.id AND entry_id IS NULL;
                UPDATE owner_submission_undo SET job_id=(
                    SELECT 'external:'||coalesce(p.application_id,p.entry_id) FROM application_links l
                    JOIN application_ledger p USING(entry_id) WHERE l.job_id=OLD.id)
                WHERE job_id=OLD.id AND EXISTS (SELECT 1 FROM application_links WHERE job_id=OLD.id AND entry_id IS NOT NULL);
                UPDATE application_links SET job_id='external:'||coalesce(
                   (SELECT application_id FROM application_ledger WHERE entry_id=application_links.entry_id),entry_id)
                WHERE job_id=OLD.id; END''')
    c.execute('INSERT INTO schema_migrations VALUES(?,?,?)', (VERSION, time.time(), '{}'))
