from copy import copy
from shutil import copyfile
import sqlite3
from contextlib import closing

import pytest
from jobs_radar import decision_answers


@pytest.fixture
def model_only(monkeypatch):
    """Keep every field on the answer-model path; Decisions routing has its own tests."""
    monkeypatch.setattr(decision_answers, 'eligible', lambda field: False)


@pytest.fixture(scope='session')
def store_template(tmp_path_factory):
    """One empty schema per worker. Startup and migration tests use Store directly."""
    from jobs_radar.store import Store
    template = Store(tmp_path_factory.mktemp('template') / 'empty.sqlite')
    with closing(sqlite3.connect(template.path)) as db:
        assert db.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()[0] == 0
    return template


@pytest.fixture
def empty_store(tmp_path, store_template):
    # Store holds flags and a path, never an open connection or shared cache.
    store = copy(store_template)
    store.path = tmp_path / 'fixture.sqlite'
    copyfile(store_template.path, store.path)
    return store
