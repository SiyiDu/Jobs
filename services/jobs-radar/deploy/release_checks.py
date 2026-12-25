"""Run release checks against an isolated, exact committed checkout.

Receipts bind tests, cross-repository fixtures and the eventual image to one
source archive. They are build evidence, not browser or production acceptance.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import subprocess
import tarfile
from concurrent.futures import ThreadPoolExecutor

from release_helpers import bounded

CHECKS = ('website-tests', 'website-build', 'website-artifacts', 'service-lint', 'service-tests')
INPUTS = ('services/jobs-radar', 'extensions/speedyapply-local', 'scripts')


def checksum(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def receipt_hash(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def validate_receipt(value, commit, source_hash):
    if (not isinstance(value, dict) or value.get('format') != 1 or value.get('commit') != commit
            or value.get('sourceSha256') != source_hash
            or not re.fullmatch(r'[a-f0-9]{64}', value.get('testInputsSha256', ''))
            or value.get('checks') != {name: 'passed' for name in CHECKS}):
        raise ValueError('Release requires passing tests for the exact committed inputs')
    return receipt_hash(value)


def archive_test_inputs(root, commit, destination, run):
    timestamp = run(['git', '-C', str(root), 'show', '-s', '--format=%ct', commit])
    if not re.fullmatch(r'[0-9]+', timestamp):
        raise ValueError('Invalid release-test input timestamp')
    run(['git', '-C', str(root), 'archive', '--format=tar', '--mtime=@' + timestamp,
         '--output=' + str(destination), commit, *INPUTS])


SHELL_TESTS = ('tests/test_release_entry.py', 'tests/test_release_switch.py')
SHELL_ONLY = {*SHELL_TESTS, 'deploy/release.sh', 'deploy/switch_release.sh',
              'tests/fixtures/release_commands.py', 'tests/fixtures/release_entry_commands.py',
              'tests/fixtures/release_helper_host.py'}
# Only exclude known private implementation inputs from unrelated groups.
# Shared contracts, tools, configuration and unknown paths affect every group.
SERVICE_ONLY = {path for name in (
    'release_status', 'screening', 'job_details', 'posting_requirements', 'job_search',
    'decision_answers', 'simple_answers', 'answer_jobs', 'answer_timing', 'writing_context',
    'question_translation', 'profile_answers', 'job_availability', 'recruiting')
    for path in (f'jobs_radar/{name}.py', f'tests/test_{name}.py')}


def group_keys(inputs, tools):
    """Fingerprint actual extracted bytes, including added and removed paths."""
    groups = {name: {} for name in ('website', 'switch', 'service')}
    for path, digest in inputs.items():
        name = path.removeprefix(INPUTS[0] + '/')
        if name not in SERVICE_ONLY and name not in SHELL_ONLY:
            groups['website'][path] = digest
        if name not in SERVICE_ONLY and not name.startswith(('web/src/', 'web/tests/')):
            groups['switch'][path] = digest
        if name not in SHELL_ONLY:
            groups['service'][path] = digest
    return {name: receipt_hash([tools, files]) for name, files in groups.items()}


def tool_versions(python, npm, env):
    # Match the interpreter actually running the checks, including installed plugins.
    versions = [sys.platform, os.name]
    for args in ([python, '-c', 'import sys,platform,importlib.metadata as m; print(sys.version,platform.platform(),sorted((d.name,d.version) for d in m.distributions()))'],
                 ['node', '--version'], [npm, '--version'], ['bash', '--version']):
        try:
            result = bounded(args, env=env, timeout=12)
        except (OSError, subprocess.TimeoutExpired):
            return None
        if result.returncode or not result.stdout.strip():
            return None
        versions.append(result.stdout.strip())
    return versions


def run_checks(root, commit, source_hash, folder, stage_vendor, previous=None, invoke=None):
    root, folder = Path(root), Path(folder)
    workspace = folder / 'checks-workspace'
    archive = folder / 'test-inputs.tar'
    environment = {key: value for key, value in os.environ.items()
                   if key in {'PATH', 'HOME', 'SystemRoot', 'SYSTEMROOT', 'TMP', 'TEMP', 'TMPDIR', 'LANG', 'LC_ALL'}}

    def run(args, cwd=None, name=None, timeout=900):
        result = (invoke or bounded)(args, cwd=cwd, env=environment, timeout=timeout)
        if name:
            (folder / (name + '.log')).write_text(result.stdout + result.stderr)
        if result.returncode:
            raise RuntimeError('Release check failed: ' + (name or str(args[0])) + '\n' + (result.stderr or result.stdout)[-2000:])
        return result.stdout.strip()

    archive_test_inputs(root, commit, archive, run)
    workspace.mkdir(mode=0o700)
    with tarfile.open(archive) as source:
        for member in source:
            parts = Path(member.name).parts
            if (member.name.startswith(('/', '\\')) or '..' in parts
                    or not (member.isfile() or member.isdir())
                    or any(part.lower() in {'.env', '.git', '.qa', 'data', 'secrets', 'credentials', '.ssh', 'source-materials'} for part in parts)
                    or re.search(r'\.env\.|\.sqlite|\.(pem|p12|pfx)$', member.name, re.I)):
                raise ValueError('Unsafe release-test input: ' + member.name)
        source.extractall(workspace, filter='data')
    original = {path: checksum(path) for path in workspace.rglob('*') if path.is_file()}
    service = workspace / INPUTS[0]
    stage_vendor(root, service)
    npm = 'npm.cmd' if os.name == 'nt' else 'npm'
    # Install only inside this generated checkout. No credentials are forwarded;
    # the licensed package is the existing integrity-checked local tarball.
    def install(relative):
        # HTTP, snapshot and corpus fixtures exercise the real client. They
        # need its JS runtime, not the extension UI, compiler or packaging.
        mode = '--omit=dev' if relative == INPUTS[1] else '--include=dev'
        run([npm, 'ci', mode, '--no-audit', '--no-fund'], workspace / relative,
            'dependencies-' + Path(relative).name)
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(install, ('services/jobs-radar/web', INPUTS[1])))
    local_python = root / INPUTS[0] / '.venv' / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
    python = os.environ.get('JOBS_BUILD_PYTHON') or (str(local_python) if local_python.is_file() else sys.executable)
    run([python, '-m', 'ruff', 'check', '.'], service, 'service-lint')

    # Both suites serve the compiled assets, so finish the single build first.
    run([npm, 'run', 'build'], service / 'web', 'website-build')
    run([npm, 'run', 'test:build'], service / 'web', 'website-artifacts')
    tools = tool_versions(python, npm, environment)
    inputs = {p.relative_to(workspace).as_posix(): (value, p.stat().st_mode & 0o111)
              for p, value in original.items()}
    keys = group_keys(inputs, tools) if tools else {}
    previous = previous or {}
    if not isinstance(previous.get('groupKeys'), dict):
        previous = {}
    reused = {group: previous['commit'] for group, key in keys.items()
              if previous.get('groupKeys', {}).get(group) == key}
    for group, revision in reused.items():
        print(f'Reusing {group} checks from {revision[:12]}', file=sys.stderr)
    with ThreadPoolExecutor(max_workers=1) as pool:
        web = None if 'website' in reused else pool.submit(run, [npm, 'test'], service / 'web', 'website-tests')
        if not {'switch', 'service'} <= reused.keys():
            selection = []
            if 'service' in reused:
                selection = list(SHELL_TESTS)
            elif 'switch' in reused:
                selection = ['--ignore=' + path for path in SHELL_TESTS]
            run([python, '-m', 'pytest', '-q', '-n', 'auto', '--dist=worksteal', *selection],
                service, 'service-tests', timeout=1200)
        if web:
            web.result()
    # Deliver exactly the tested website, without a second npm build in Docker.
    static = service / 'jobs_radar/static'
    if static.exists():
        if static.is_symlink() or any(item.is_symlink() for item in static.rglob('*')):
            raise ValueError('Unexpected link in built website')
        static.rename(folder / 'checked-static')
    if any(not path.is_file() or path.is_symlink() or checksum(path) != expected
           for path, expected in original.items()):
        raise ValueError('Release-test source changed during validation')
    receipt = {'format': 1, 'commit': commit, 'sourceSha256': source_hash,
               'testInputsSha256': checksum(archive), 'groupKeys': keys, 'reusedFrom': reused,
               'checks': {name: 'passed' for name in CHECKS}}
    validate_receipt(receipt, commit, source_hash)
    (folder / 'tests.json').write_text(json.dumps(receipt, indent=2) + '\n')
    # Keep input archive and bounded logs; disposable installs have no recovery value.
    if workspace.resolve() != workspace.absolute() or workspace.parent != folder:
        raise ValueError('Unexpected release-test cleanup path')
    shutil.rmtree(workspace)
    return receipt
