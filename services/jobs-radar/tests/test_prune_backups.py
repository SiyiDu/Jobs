from itertools import product
import gzip
import os
import sqlite3

import pytest

from deploy_module import module

prune_backups = module('prune_backups')


def backup(directory, name, mtime, compressed=False):
    database = directory / name
    with sqlite3.connect(database) as connection:
        connection.execute('create table marker(value)')
    connection.close()
    for suffix in ('-wal', '-shm'):
        (directory / (name + suffix)).write_bytes(b'sidecar')
    path = database
    if compressed:
        path = directory / (name + '.gz')
        path.write_bytes(gzip.compress(database.read_bytes()))
        database.unlink()
    os.utime(path, (mtime, mtime))
    return path


@pytest.mark.parametrize('compressed', tuple(product((False, True), repeat=3)))
@pytest.mark.parametrize('keep', (1, 2, 3))
def test_retention_removes_only_old_backups_and_their_orphaned_sidecars(tmp_path, monkeypatch, compressed, keep):
    monkeypatch.setattr(prune_backups, 'BACKUPS', tmp_path.resolve())
    backups = [backup(tmp_path, f'jobs-{i}.sqlite', i, zipped) for i, zipped in enumerate(compressed)]
    audit = tmp_path / 'pre-board-state.json'
    audit.write_text('{}')
    prune_backups.prune(tmp_path, keep)
    for i, db in enumerate(backups):
        retained = i >= len(backups) - keep
        assert db.exists() == retained
        for suffix in ('-shm', '-wal'):
            sidecar = tmp_path / f'jobs-{i}.sqlite{suffix}'
            if compressed[i] or not retained:
                assert sidecar.exists() == retained
    assert audit.read_text() == '{}'
