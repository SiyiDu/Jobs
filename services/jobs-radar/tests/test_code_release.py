import json
import sqlite3

import pytest
from deploy_module import module
from jobs_radar.server import create_server
from jobs_radar.store import Store

code = module('code_release')


def test_startup_checks_versions_without_migrating(tmp_path, monkeypatch):
    path = tmp_path / 'test.sqlite'
    monkeypatch.setenv('JOBS_BROWSER_OBSERVE_ENABLED', '1')
    with pytest.raises(FileNotFoundError):
        Store(path, ready=True)
    create_server(Store(path))
    with sqlite3.connect(path) as db:
        db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        version = db.execute('PRAGMA data_version').fetchone()
        store = Store(path, ready=True)
        store.starting = True
        create_server(store)
        assert version == db.execute('PRAGMA data_version').fetchone()
        db.execute("DELETE FROM schema_migrations WHERE name='profile-tags-v1'")
    with pytest.raises(ValueError, match='Full migration'):
        Store(path, ready=True)


def test_only_compatible_code_uses_the_runtime(tmp_path):
    before, after = tmp_path / 'old', tmp_path / 'new'
    name = 'jobs_radar/logic.py'
    for folder in (before, after):
        (folder / 'jobs_radar').mkdir(parents=True)
        (folder / name).write_text('def initialize(c): pass\n')
    change = after / name
    change.write_text(change.read_text() + 'def decide(): return 42\n')
    code.check_scope(before, after, [name])
    for bad in ('requirements-lock.txt', 'deploy/release.sh', 'jobs_radar/database.py'):
        with pytest.raises(ValueError):
            code.check_scope(before, after, [bad])
    change.write_text('def initialize(c): c.execute("UPDATE a SET b=1")')
    with pytest.raises(ValueError):
        code.check_scope(before, after, [name])
    (after / 'jobs_radar/web.py').touch()
    with pytest.raises(ValueError):
        code.check_scope(before, after, ['jobs_radar/web.py'])


def test_runtime_mount_is_immutable_and_shared(tmp_path):
    stage = tmp_path / 'stage'
    for name in ('jobs_radar', 'config', 'contracts'):
        (stage / name).mkdir(parents=True)
    for name in ('pyproject.toml', 'requirements-lock.txt'):
        (stage / name).touch()
    target = 'b' * 12
    code.mount(stage, target, 'a' * 12, 'b' * 40)
    cfg = json.loads((stage / 'compose.override.yaml').read_text())['services']
    assert set(cfg) == {'mcp', 'collector', 'admin'}
    assert all(service['volumes'] == [f'{tmp_path}/code-{target}:/code:ro']
               and service['labels']['release'] == target for service in cfg.values())
    (stage / 'jobs_radar/change.py').touch()
    with pytest.raises(ValueError, match='immutable'):
        code.mount(stage, target, 'a' * 12, 'b' * 40)
