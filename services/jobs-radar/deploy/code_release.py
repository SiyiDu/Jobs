"""Small, committed service releases. Reuse the last full image and its website."""
import argparse
import ast
import gzip
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile

from local_build import SERVICE, archive_source, command, committed_source, digest
from web_release import web_contract


# Shared startup, storage, migration and materialized-index inputs use full release.
FULL = set('''database migrations store application_storage application_schema application_kind
posting_migrations release_compatibility board_index posting_fields geography
intern_companies scope cli web_bundles maintenance'''.split())


def storage_inputs(path):
    """Catch embedded schema definitions and migration hooks in business modules."""
    if not path.exists():
        return []
    return [ast.dump(n) for n in ast.walk(ast.parse(path.read_bytes()))
            if (isinstance(n, ast.Constant) and isinstance(n.value, str) and
                re.search(r'\b(?:CREATE|ALTER|DROP)\s+(?:UNIQUE\s+)?(?:TABLE|INDEX|TRIGGER|VIEW)\b|schema_migrations', n.value, re.I))
            or (isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and
                n.name.startswith(('initialize', 'migrate', 'backfill', '__init__')))]


def check_scope(before, after, changes):
    if web_contract(before) != web_contract(after):
        raise ValueError('Website contract changed. Use a full release.')
    for name in changes:
        p = Path(name)
        if name.startswith('tests/') or (len(p.parts) == 1 and name.endswith('.md')):
            continue
        if (len(p.parts) != 2 or p.parent.name != 'jobs_radar' or
                p.suffix not in ('.py', '.json') or p.stem in FULL or
                (p.suffix == '.py' and storage_inputs(before / p) != storage_inputs(after / p))):
            raise ValueError(f'Full release required for {name}')


def package(base, destination, extra_tests):
    root, commit, short = committed_source()
    if not re.fullmatch('[0-9a-f]{12,40}', base):
        raise ValueError('Invalid production revision')
    git = ['git', '-C', str(root)]
    command([*git, 'merge-base', '--is-ancestor', base, commit])
    changes = command([*git, 'diff', '--no-renames', '--name-only', base, commit, '--', SERVICE])
    changes = [name.removeprefix(SERVICE + '/') for name in changes.splitlines()]
    if not any(name.startswith('jobs_radar/') for name in changes):
        raise ValueError('No runtime changes to release')
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        for rev, folder in ((base, tmp / 'before'), (commit, tmp / 'after')):
            archive_source(root, rev, tmp / 'source.tar')
            with tarfile.open(tmp / 'source.tar') as source:
                source.extractall(folder, filter='data')
        check_scope(tmp / 'before', folder, changes)
        tests = {'tests/test_code_release.py', *extra_tests}
        for name in changes:
            if name.startswith('tests/test_') and name.endswith('.py') and (folder / name).is_file():
                tests.add(name)
            default = f'tests/test_{Path(name).stem}.py'
            if (folder / default).is_file():
                tests.add(default)
        if any(not re.fullmatch(r'tests/test_[\w]+\.py', t) for t in tests):
            raise ValueError('Pass service test paths such as tests/test_job_details.py')
        if len(tests) == 1:
            raise ValueError('Specify a focused test for this change')
        python = os.environ.get('JOBS_BUILD_PYTHON') or str(root / SERVICE / '.venv/bin/python')
        env = {k: os.environ[k] for k in ('HOME', 'PATH', 'TMPDIR', 'LANG') if k in os.environ}
        print('Checking', *sorted(tests), file=sys.stderr, flush=True)
        for args in (['ruff', 'check', '.'], ['pytest', '-q', *sorted(tests)]):
            subprocess.run([python, '-m', *args], cwd=folder, env=env, check=True, timeout=300, stdout=sys.stderr)
        with (tmp / 'source.tar').open('rb') as source, gzip.open(destination, 'wb', compresslevel=3) as out:
            shutil.copyfileobj(source, out)
        # Tests ran on an extracted copy. Never ship test output or the live checkout.
        archive_source(root, commit, tmp / 'expected.tar')
        if digest(tmp / 'source.tar') != digest(tmp / 'expected.tar') or committed_source()[1] != commit:
            raise ValueError('Source changed during validation')
        print(short, commit, digest(destination), destination.stat().st_size)


def mount(stage, target, runtime, commit):
    """A separate immutable directory keeps already-running collectors on their version."""
    if not re.fullmatch('[0-9a-f]{40}', commit) or commit[:12] != target:
        raise ValueError('Invalid code identity')
    directory = stage.parent / ('code-' + target)
    names = ['jobs_radar', 'config', 'contracts', 'pyproject.toml', 'requirements-lock.txt']
    with tempfile.TemporaryDirectory(dir=stage.parent) as tmp:
        folder = Path(tmp) / 'code'
        folder.mkdir(mode=0o755)
        for name in names:
            item = stage / name
            if item.is_dir():
                shutil.copytree(item, folder / name, ignore=shutil.ignore_patterns('__pycache__'))
            else:
                shutil.copyfile(item, folder / name)
        for path in [folder, *folder.rglob('*')]:
            path.chmod(0o755 if path.is_dir() else 0o644)
        if directory.exists():
            def hashes(base):
                return {p.relative_to(base): digest(p) for p in base.rglob('*') if p.is_file()}
            if directory.is_symlink() or hashes(folder) != hashes(directory):
                raise ValueError('Existing immutable code differs')
        else:
            folder.rename(directory)
    (stage / 'RUNTIME').write_text(runtime + '\n')
    override = dict(working_dir='/code', volumes=[f'{directory}:/code:ro'],
                    labels={'release': target, 'org.opencontainers.image.revision': commit})
    (stage / 'compose.override.yaml').write_text(json.dumps(
        {'services': {name: override for name in ('mcp', 'collector', 'admin')}}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='action', required=True)
    build = sub.add_parser('package')
    build.add_argument('base')
    build.add_argument('destination', type=Path)
    build.add_argument('tests', nargs='*')
    setup = sub.add_parser('mount')
    setup.add_argument('stage', type=Path)
    setup.add_argument('target')
    setup.add_argument('runtime')
    setup.add_argument('commit')
    args = parser.parse_args()
    if args.action == 'package':
        package(args.base, args.destination, args.tests)
    else:
        mount(args.stage, args.target, args.runtime, args.commit)
