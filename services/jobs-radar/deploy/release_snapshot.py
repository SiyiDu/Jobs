"""Release snapshot tool: online database copies and byte digests (stdlib only).

The release driver passes this file's text to a helper container, so it works
with any image. A copy taken with SQLite's backup API is consistent while the
website keeps writing. A digest first merges any committed write-ahead log, so
two digests are equal exactly when the stored data is byte-for-byte unchanged.
"""
import argparse
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import sqlite3

SIDECARS = ('-wal', '-shm', '-journal')


def remove(path):
    path = Path(path)
    for candidate in [path, *(path.with_name(path.name + suffix) for suffix in SIDECARS)]:
        if candidate.is_symlink():
            raise ValueError('Snapshot path must not be a link: ' + str(candidate))
        candidate.unlink(missing_ok=True)


def copy(source, destination, *, replace=False, check=False):
    source, destination = Path(source).resolve(strict=True), Path(destination).absolute()
    if destination == source:
        raise ValueError('Snapshot must be a separate file')
    destination.parent.mkdir(parents=True, exist_ok=True)
    if replace:
        remove(destination)
    # Exclusive creation refuses an existing file or link instead of overwriting it.
    os.close(os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
    with closing(sqlite3.connect(source.as_uri() + '?mode=ro', uri=True)) as live:
        with closing(sqlite3.connect(destination)) as target:
            live.backup(target)
    report = {'snapshot': str(destination), 'bytes': destination.stat().st_size}
    if check:
        with closing(sqlite3.connect(destination)) as connection:
            if connection.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
                raise ValueError('Snapshot integrity check failed')
            if connection.execute('PRAGMA foreign_key_check').fetchone():
                raise ValueError('Snapshot has broken foreign key references')
        report['integrity'] = 'ok'
    return report


def digest(path):
    path = Path(path).resolve(strict=True)
    with closing(sqlite3.connect(path)) as connection:
        busy, _, _ = connection.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()
        if busy:
            raise ValueError('Snapshot is still in use')
    wal = path.with_name(path.name + '-wal')
    if wal.exists() and wal.stat().st_size:
        raise ValueError('Snapshot log was not merged')
    value = hashlib.sha256()
    with path.open('rb') as source:
        while block := source.read(1 << 20):
            value.update(block)
    return {'snapshot': str(path), 'sha256': value.hexdigest(), 'bytes': path.stat().st_size}


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    take = commands.add_parser('copy')
    take.add_argument('source', type=Path)
    take.add_argument('destination', type=Path)
    take.add_argument('--replace', action='store_true')
    take.add_argument('--check', action='store_true')
    measure = commands.add_parser('digest')
    measure.add_argument('path', type=Path)
    measure.add_argument('--remove', action='store_true')
    discard = commands.add_parser('remove')
    discard.add_argument('path', type=Path)
    args = parser.parse_args()
    if args.command == 'copy':
        result = copy(args.source, args.destination, replace=args.replace, check=args.check)
    elif args.command == 'digest':
        result = digest(args.path)
        if args.remove:
            remove(args.path)
    else:
        remove(args.path)
        result = {'removed': str(args.path)}
    print(json.dumps(result, sort_keys=True))


if __name__ == '__main__':
    main()
