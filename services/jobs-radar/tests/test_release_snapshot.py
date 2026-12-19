import json
from pathlib import Path
import sqlite3
import subprocess
import sys

import pytest

from deploy_module import module

tool = module('release_snapshot')
SOURCE = Path(__file__).parents[1] / 'deploy' / 'release_snapshot.py'


def live_database(path):
    connection = sqlite3.connect(path)
    connection.execute('PRAGMA journal_mode=WAL')
    connection.execute('CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT)')
    connection.executemany('INSERT INTO notes(body) VALUES(?)', [('synthetic %d' % i,) for i in range(200)])
    connection.commit()
    return connection


def rows(path):
    with sqlite3.connect(path) as connection:
        return connection.execute('SELECT count(*) FROM notes').fetchone()[0]


def test_copy_while_another_connection_is_writing_keeps_only_committed_rows(tmp_path):
    live = tmp_path / 'jobs.sqlite'
    writer = live_database(live)
    writer.execute('BEGIN IMMEDIATE')
    writer.execute("INSERT INTO notes(body) VALUES('uncommitted')")
    report = tool.copy(live, tmp_path / 'run/pre-change.sqlite', check=True)
    writer.rollback()
    writer.close()
    assert report['integrity'] == 'ok'
    assert rows(tmp_path / 'run/pre-change.sqlite') == 200


def test_copy_refuses_an_existing_file_and_replace_removes_its_sidecars(tmp_path):
    live = tmp_path / 'jobs.sqlite'
    live_database(live).close()
    snapshot = tmp_path / 'pre-change.sqlite'
    snapshot.write_bytes(b'older snapshot')
    with pytest.raises(FileExistsError):
        tool.copy(live, snapshot)
    stale = tmp_path / 'pre-change.sqlite-wal'
    stale.write_bytes(b'stale log')
    tool.copy(live, snapshot, replace=True)
    assert not stale.exists()
    assert rows(snapshot) == 200


def test_digest_is_stable_across_reads_and_changes_with_any_stored_change(tmp_path):
    live = tmp_path / 'jobs.sqlite'
    live_database(live).close()
    snapshot = tmp_path / 'trial.sqlite'
    tool.copy(live, snapshot)
    before = tool.digest(snapshot)['sha256']
    with sqlite3.connect(snapshot) as connection:
        connection.execute('SELECT * FROM notes').fetchall()
        connection.execute('CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY, body TEXT)')
    connection.close()
    assert tool.digest(snapshot)['sha256'] == before
    with sqlite3.connect(snapshot) as connection:
        connection.execute('CREATE TABLE added(value)')
    connection.close()
    assert tool.digest(snapshot)['sha256'] != before


def test_digest_counts_writes_left_in_the_log_by_a_process_that_was_killed(tmp_path):
    live = tmp_path / 'jobs.sqlite'
    live_database(live).close()
    snapshot = tmp_path / 'trial.sqlite'
    tool.copy(live, snapshot)
    before = tool.digest(snapshot)['sha256']
    subprocess.run([sys.executable, '-c', '''import os, sqlite3, sys
connection = sqlite3.connect(sys.argv[1])
connection.execute("UPDATE notes SET body='changed' WHERE id=1")
connection.commit()
os._exit(0)''', str(snapshot)], check=True)
    assert Path(str(snapshot) + '-wal').stat().st_size
    assert tool.digest(snapshot)['sha256'] != before


def test_repeat_start_of_the_same_version_leaves_its_snapshot_unchanged(tmp_path):
    from jobs_radar.server import create_server
    from jobs_radar.store import Store
    live = tmp_path / 'jobs.sqlite'
    create_server(Store(live), 'https://jobs.example.test')
    trial = tmp_path / 'run/trial.sqlite'
    tool.copy(live, trial)
    before = tool.digest(trial)['sha256']
    create_server(Store(trial), 'https://jobs.example.test')
    assert tool.digest(trial)['sha256'] == before


def test_driver_runs_the_file_text_and_removes_the_trial_copy(tmp_path):
    live = tmp_path / 'jobs.sqlite'
    live_database(live).close()
    def run(*args):
        result = subprocess.run([sys.executable, '-c', SOURCE.read_text(), *args], capture_output=True, text=True, check=True)
        return json.loads(result.stdout.splitlines()[-1])
    assert run('copy', str(live), str(tmp_path / 'pre-change.sqlite'), '--check')['integrity'] == 'ok'
    run('copy', str(tmp_path / 'pre-change.sqlite'), str(tmp_path / 'trial.sqlite'))
    first = run('digest', str(tmp_path / 'trial.sqlite'))['sha256']
    assert run('digest', str(tmp_path / 'trial.sqlite'), '--remove')['sha256'] == first
    assert not list(tmp_path.glob('trial.sqlite*'))
    assert rows(tmp_path / 'pre-change.sqlite') == 200
