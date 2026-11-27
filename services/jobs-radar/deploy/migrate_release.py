"""Check that a database snapshot has a format this release can serve; never writes.

Run by the candidate image against the release snapshot while the website stays
up. Schema changes happen when the new version starts; historical repairs are
never rerun here.
"""
import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3

from jobs_radar.application_schema import table_exists
from jobs_radar.release_compatibility import APPLICATIONS, DIAGNOSTICS, SUBMISSIONS
from jobs_radar.profile_contract import assert_profile


def check(database):
    database = Path(database).resolve(strict=True)
    with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True)) as connection:
        connection.row_factory = sqlite3.Row
        profiles = 0
        if table_exists(connection, 'owner_profiles'):
            for row in connection.execute('SELECT profile FROM owner_profiles WHERE deleted=0'):
                assert_profile(json.loads(row['profile']))
                profiles += 1
        for table, version in [('schema_migrations', APPLICATIONS), ('schema_migrations', SUBMISSIONS), ('diagnostic_migrations', DIAGNOSTICS)]:
            if not table_exists(connection, table) or not connection.execute(f'SELECT 1 FROM {table} WHERE name=?', (version,)).fetchone():
                raise ValueError('Unsupported database format: ' + version + '; use the archived migration release before upgrading')
    return {'profilesValidated': profiles, 'formatValidated': True}


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('database', type=Path)
    parser.add_argument('--report', type=Path, required=True)
    args = parser.parse_args()
    report = check(args.database)
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report))


if __name__ == '__main__':
    main()
