import hashlib
import importlib.util
from pathlib import Path
import sqlite3

import pytest



def implementation():
    path = Path(__file__).parents[1] / 'deploy' / 'migrate_release.py'
    spec = importlib.util.spec_from_file_location('release_migration', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def current_database(path):
    from jobs_radar.store import Store
    store = Store(path)
    return store


def test_current_format_validation_is_readonly_and_makes_no_copy(tmp_path):
    database = tmp_path / 'current.sqlite'
    current_database(database)
    before = hashlib.sha256(database.read_bytes()).hexdigest()
    report = implementation().check(database)
    assert report == {'profilesValidated': 0, 'formatValidated': True}
    assert hashlib.sha256(database.read_bytes()).hexdigest() == before
    assert sorted(path.name for path in tmp_path.iterdir() if not path.name.startswith('current.sqlite-')) == ['current.sqlite']


@pytest.mark.parametrize('marker', ['applications-v2', 'native-extension-submission-reporting-v1', 'diagnostics-v2-2026-09-26'])
def test_missing_legacy_completion_marker_rejects_without_writes(tmp_path, marker):
    database = tmp_path / 'current.sqlite'
    store = current_database(database)
    with store.connect(True) as c:
        for table in ['schema_migrations', 'diagnostic_migrations']:
            c.execute('DELETE FROM ' + table + ' WHERE name=?', (marker,))
    before = hashlib.sha256(database.read_bytes()).hexdigest()
    with pytest.raises(ValueError, match='Unsupported database format'):
        implementation().check(database)
    assert hashlib.sha256(database.read_bytes()).hexdigest() == before


def test_empty_database_initializes_but_legacy_rows_require_archived_release(tmp_path):
    from jobs_radar.store import Store
    database = tmp_path / 'new.sqlite'
    Store(database)
    with sqlite3.connect(database) as c:
        assert c.execute("SELECT 1 FROM schema_migrations WHERE name='applications-v2'").fetchone()
        c.execute('DELETE FROM schema_migrations')
        c.execute("INSERT INTO applications(job_id,status,updated) VALUES('legacy','not_started',0)")
    with pytest.raises(ValueError, match='Unsupported legacy'):
        Store(database)


def test_maintenance_blocks_auth_and_read_side_effects_before_any_route(tmp_path, monkeypatch):
    from starlette.testclient import TestClient
    from jobs_radar.store import Store
    from jobs_radar.server import create_server
    from test_auth_mcp import ORIGIN, connect, rpc
    database = tmp_path / 'live.sqlite'
    flag = tmp_path / 'maintenance'
    monkeypatch.setenv('JOBS_MAINTENANCE_FILE', str(flag))
    store = Store(database)
    server = create_server(store, ORIGIN)
    with TestClient(server.streamable_http_app(), headers={'X-Jobs-Protocol': '2'}, base_url=ORIGIN) as client:
        token, _ = connect(client, store)
        with sqlite3.connect(database) as connection:
            before = list(connection.iterdump())
        flag.write_text('test release')
        for path in ['/authorize', '/consent', '/api/jobs', '/api/manage/state', '/api/browser/session']:
            result = client.get(path)
            assert result.status_code == 503, (path, result.text)
        for path in ['/register', '/token', '/revoke', '/consent', '/api/actions', '/api/extension/diagnostics']:
            assert client.post(path, json={}).status_code == 503
        assert rpc(client, token['access_token'], 'tools/list').status_code == 503
        assert client.get('/healthz').status_code == 200
        assert client.get('/.well-known/oauth-authorization-server').status_code == 200
        with sqlite3.connect(database) as connection:
            assert list(connection.iterdump()) == before
        flag.unlink()
        assert rpc(client, token['access_token'], 'tools/list').status_code == 200


def test_populated_v2_rehearsal_and_upgrade_preserve_every_field(tmp_path):
    from jobs_radar.application_schema import create
    from jobs_radar.application_storage import VERSION
    from jobs_radar.store import Store
    from test_store import observation
    from test_application_model_v2 import receipt
    from jobs_radar.extension_sync import ExtensionSync, EXTENSION_ID
    import uuid
    path = tmp_path / 'v2.sqlite'
    store = Store(path)
    store.ingest('simplify:newgrad',[observation()],'synthetic')
    sync = ExtensionSync(store)
    device = str(uuid.uuid4())
    sync.pair(device, EXTENSION_ID)
    event = receipt('ats_confirmation')
    original = sync.receive(device, event)
    with store.connect(True) as c:
        expected = [dict(r) for r in c.execute('SELECT * FROM applications ORDER BY job_id')]
        c.execute('DROP VIEW applications')
        c.execute('DROP TRIGGER detach_application')
        c.execute('DROP TABLE application_links')
        c.execute('DROP TABLE application_ledger')
        c.execute('DELETE FROM schema_migrations WHERE name=?',(VERSION,))
        c.execute("""CREATE TABLE applications(job_id TEXT PRIMARY KEY,status TEXT,version INTEGER DEFAULT 0,
                  updated REAL,detail TEXT DEFAULT '',evidence TEXT DEFAULT '[]',owner_run_id TEXT)""")
        create(c)
        for row in expected:
            c.execute('INSERT INTO applications('+','.join(row)+') VALUES('+','.join('?' for _ in row)+')',list(row.values()))
        c.execute("INSERT INTO applications(job_id,status) VALUES('untouched','not_started')")
    # The release check only reads; the new version splits the table when it starts.
    assert implementation().check(path)['formatValidated']
    with sqlite3.connect(path) as c:
        assert c.execute("SELECT type FROM sqlite_master WHERE name='applications'").fetchone()[0]=='table'
    reopened = Store(path)
    with reopened.connect(True) as c:
        assert dict(c.execute('SELECT * FROM applications WHERE job_id=?',(original['job_id'],)).fetchone()) == expected[0]
        assert c.execute('SELECT count(*) FROM application_ledger').fetchone()[0] == 1
        assert c.execute("SELECT entry_id FROM application_links WHERE job_id='untouched'").fetchone()[0] is None
        c.execute("INSERT OR IGNORE INTO applications(job_id,status) VALUES(?,'not_started')",(original['job_id'],))
        assert dict(c.execute('SELECT * FROM applications WHERE job_id=?',(original['job_id'],)).fetchone()) == expected[0]
    assert ExtensionSync(reopened).receive(device,event) == original
