from contextlib import closing
import sqlite3

import pytest

from deploy_module import module
from jobs_radar.board import Board
from jobs_radar.board_index import VERSION
from jobs_radar.screening_progress import ScreeningProgress
from jobs_radar.server import create_server
from jobs_radar.store import Store
from test_board_queries import source

storage = module('storage_plan')
rebuild = module('board_release')


def installed(path):
    store = Store(path)
    ScreeningProgress(store)
    create_server(store)
    return store


def test_plan_adopts_or_creates_without_replaying_history(tmp_path):
    path = tmp_path / 'jobs.sqlite'
    store = installed(path)
    assert storage.plan(path) == 'current'
    with store.connect(True) as db:
        db.execute("DELETE FROM schema_migrations WHERE name='001-source-screening'")
        db.execute("INSERT INTO source_screening VALUES('test','policy',123)")
    assert storage.plan(path) == 'additive'
    storage.add(path)
    storage.add(path)
    with store.connect(True) as db:
        assert db.execute('SELECT completed FROM source_screening').fetchone()[0] == 123
        db.execute('DROP TABLE source_screening')
    assert storage.plan(path) == 'guarded'
    with store.connect(True) as db:
        db.execute("DELETE FROM schema_migrations WHERE name='001-source-screening'")
    assert storage.plan(path) == 'additive'
    storage.add(path)
    assert storage.plan(path) == 'current'
    with store.connect(True) as db:
        db.execute('DROP INDEX board_jobs_sorted')
    assert storage.plan(path) == 'guarded'


def test_shadow_board_replays_concurrent_writes_and_preserves_old_board_on_failure(tmp_path):
    path = tmp_path / 'jobs.sqlite'
    store = installed(path)
    stream = 'simplify:newgrad'
    store.ingest(stream, [source(1)], 'first')
    with store.connect(True) as db:
        db.execute("UPDATE board_index_version SET version='old'")
    assert storage.plan(path) == 'board'
    shadow = tmp_path / 'board.sqlite'
    with closing(sqlite3.connect(path, uri=True)) as db:
        rebuild.prepare(db, shadow)
        # The old service has already drained its own refresh queue by cutover.
        store.ingest(stream, [source(1, title='Edited'), source(2, title='New')], 'second')
        before = Board(store).list()
        assert before['total'] == 2
        db.execute("""CREATE TRIGGER fail_publish BEFORE INSERT ON board_jobs
                      BEGIN SELECT RAISE(ABORT, 'stop'); END""")
        with pytest.raises(sqlite3.IntegrityError, match='stop'), db:
            rebuild.publish(db, shadow)
        assert db.execute('SELECT version FROM board_index_version').fetchone()[0] == 'old'
        assert Board(store).list()['jobs'] == before['jobs']
        db.execute('DROP TRIGGER fail_publish')
        db.execute('DETACH prepared_board')
        with db:
            rebuild.publish(db, shadow)
        assert db.execute('SELECT version FROM board_index_version').fetchone()[0] == VERSION
        assert not db.execute("SELECT 1 FROM sqlite_master WHERE name LIKE 'release_board_%'").fetchone()
    assert Board(Store(path, ready=True)).list()['jobs'] == before['jobs']
