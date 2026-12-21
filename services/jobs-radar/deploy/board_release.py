"""Prepare a compatible board projection online, then publish under maintenance."""
from contextlib import closing
from pathlib import Path
import sqlite3
import sys

# Match the public server's /app package and its sibling config directory.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from jobs_radar.board_index import VERSION, refresh

PROJECTION = ('board_jobs', 'board_source_companies', 'board_source_titles', 'board_refresh')


def cleanup(db):
    for event in ('INSERT', 'UPDATE'):
        db.execute(f'DROP TRIGGER IF EXISTS release_board_{event}')
    db.execute('DROP TABLE IF EXISTS release_board_delta')


def prepare(db, path):
    # The existing board_refresh queue is drained by writers. Remember each
    # invalidation independently, even if an old writer already refreshed it.
    db.execute('BEGIN IMMEDIATE')
    cleanup(db)
    db.execute('CREATE TABLE release_board_delta(job_id TEXT PRIMARY KEY)')
    for event in ('INSERT', 'UPDATE'):
        db.execute(f'''CREATE TRIGGER release_board_{event} AFTER {event} ON board_refresh
                       BEGIN INSERT INTO release_board_delta VALUES(NEW.job_id)
                       ON CONFLICT DO NOTHING; END''')
    db.commit()
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    path.touch(mode=0o600, exist_ok=False)
    live = Path(db.execute('PRAGMA database_list').fetchone()[2])
    with closing(sqlite3.connect(path, uri=True)) as shadow, shadow:
        shadow.row_factory = sqlite3.Row
        shadow.execute('ATTACH ? AS source', (live.as_uri() + '?mode=ro',))
        shadow.execute('BEGIN')
        # Unqualified input tables resolve to the attached read-only snapshot.
        for table in PROJECTION:
            shadow.execute(f'CREATE TABLE {table} AS SELECT * FROM source.{table} WHERE 0')
            shadow.execute(f'CREATE INDEX by_{table} ON {table}(job_id)')
        shadow.execute('CREATE TABLE stream_starts AS SELECT * FROM source.stream_starts')
        shadow.execute('INSERT INTO board_refresh SELECT id,0 FROM source.jobs')
        refresh(shadow)
        shadow.execute('CREATE TABLE prepared AS SELECT ? AS version', (VERSION,))


def publish(db, path):
    db.row_factory = sqlite3.Row
    db.execute('ATTACH ? AS prepared_board', (path.resolve(strict=True).as_uri() + '?mode=ro',))
    db.execute('BEGIN IMMEDIATE')
    if db.execute('SELECT version FROM prepared_board.prepared').fetchone()[0] != VERSION:
        raise ValueError('Wrong board revision')
    for table in PROJECTION:
        db.execute(f'DELETE FROM main.{table}')
        db.execute(f'INSERT INTO main.{table} SELECT * FROM prepared_board.{table}')
    db.execute('INSERT OR REPLACE INTO board_refresh SELECT job_id,0 FROM release_board_delta')
    cleanup(db)
    refresh(db)
    db.execute('DELETE FROM board_index_version')
    db.execute('INSERT INTO board_index_version VALUES(?)', (VERSION,))


if __name__ == '__main__':
    action, database, candidate = sys.argv[1:]
    with closing(sqlite3.connect(database, timeout=15, uri=True)) as connection, connection:
        if action == 'cleanup':
            cleanup(connection)
        else:
            {'prepare': prepare, 'publish': publish}[action](connection, Path(candidate))
