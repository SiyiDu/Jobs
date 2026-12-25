"""Only independent, empty tables may be added while old writers are running."""
import time

# Append only. Keep column definitions immutable after deployment. Existing
# installations can adopt a table created before the migration was registered.
TABLES = (
    ('001-source-screening', 'source_screening', 'stream TEXT PRIMARY KEY,policy TEXT,completed REAL'),
    ('002-account-grants', 'account_grants', 'device_id TEXT PRIMARY KEY, device_hash TEXT, grant_hash TEXT UNIQUE'),
    ('003-account-vault', 'account_vault', 'id INTEGER PRIMARY KEY CHECK(id=1), ciphertext BLOB NOT NULL'),
)


def pending(c):
    todo = []
    for version, table, columns in TABLES:
        sql = f'CREATE TABLE {table}({columns})'
        actual = c.execute('SELECT sql FROM sqlite_master WHERE name=?', (table,)).fetchone()
        recorded = c.execute('SELECT 1 FROM schema_migrations WHERE name=?', (version,)).fetchone()
        if (actual and actual[0] != sql) or (recorded and not actual):
            raise ValueError(f'Unexpected storage layout for {table}')
        if not recorded:
            todo.append((version, None if actual else sql))
    return todo


def apply_additions(c):
    # Recheck under the same write lock as the DDL and receipt.
    if not c.in_transaction:
        c.execute('BEGIN IMMEDIATE')
    for version, sql in pending(c):
        if sql:
            c.execute(sql)
        c.execute('INSERT INTO schema_migrations VALUES(?,?,?)', (version, time.time(), '{}'))
