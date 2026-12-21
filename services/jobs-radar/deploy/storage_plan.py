"""Plan from the candidate image against live metadata, without running legacy repairs."""
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import tempfile

# Match the public server's /app package and its sibling config directory.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from jobs_radar.database import require_current
from jobs_radar.migrations import TABLES, apply_additions
from migrate_release import check


def missing_schema(path):
    """New unregistered tables, columns or triggers must not silently skip setup."""
    from jobs_radar.store import Store
    from jobs_radar.screening_progress import ScreeningProgress
    from jobs_radar.server import create_server
    with tempfile.TemporaryDirectory() as folder:
        store = Store(Path(folder) / 'empty.sqlite')
        ScreeningProgress(store)
        create_server(store)
        with closing(sqlite3.connect(store.path, uri=True)) as db:
            db.execute('ATTACH ? AS live', (path.resolve().as_uri() + '?mode=ro',))
            registered = {version for version, _, _ in TABLES}
            missing = db.execute("""SELECT name FROM main.schema_migrations
                EXCEPT SELECT name FROM live.schema_migrations""")
            if any(name not in registered for name, in missing):
                return True
            additions = {name for _, name, _ in TABLES}
            for name, in db.execute("SELECT name FROM main.sqlite_master WHERE type='table'"):
                if name not in additions:
                    required = {r[1] for r in db.execute(f'PRAGMA main.table_info("{name}")')}
                    if required.difference(r[1] for r in db.execute(f'PRAGMA live.table_info("{name}")')):
                        return True
            return bool(db.execute("""SELECT name FROM main.sqlite_master WHERE type IN ('index','trigger')
                AND name NOT LIKE 'sqlite_%' EXCEPT SELECT name FROM live.sqlite_master""").fetchone())


def plan(path):
    check(path)  # Includes validation against the incoming Profile schema.
    if missing_schema(path):
        return 'guarded'
    try:
        return require_current(path, planning=True)
    except ValueError:
        return 'guarded'


def add(path):
    with closing(sqlite3.connect(path.resolve(strict=True).as_uri() + '?mode=rw', uri=True, timeout=15)) as db, db:
        apply_additions(db)


if __name__ == '__main__':
    action, database = sys.argv[1:]
    path = Path(database)
    if action == 'plan':
        print(plan(path))
    elif action == 'add':
        add(path)
    else:
        raise ValueError('Unknown release action')
