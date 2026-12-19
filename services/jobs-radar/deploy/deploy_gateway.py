"""Restricted Jobs deployment command. Install a reviewed copy outside the live tree."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile

REPO = 'https://github.com/SiyiDu/Jobs.git'
DEPLOY = 'services/jobs-radar/deploy/'
SERVICE = {'manifest.json', 'source.tar', 'image.tar', 'tests.json'}
WEB = {'source.tar', 'bundle/manifest.json', 'bundle/index.html', 'bundle/manage/index.html',
       'bundle/board.css', 'bundle/board.js'}


def request(command):
    match = re.fullmatch(r'(verify|activate) (service|web) ([0-9a-f]{40})', command)
    if not match:
        raise ValueError('Expected a Jobs release action, component and commit')
    return match.groups()


def receive(stream, folder, component):
    required = SERVICE if component == 'service' else WEB
    limit = 2 * 1024**3 if component == 'service' else 128 * 1024**2
    seen = set()
    with tarfile.open(fileobj=stream, mode='r|') as archive:
        for member in archive:
            name = member.name
            chunk = component == 'web' and re.fullmatch(
                r'bundle/chunks/[A-Za-z0-9_-]+\.(?:js|css|woff2?|svg|png|webp)', name)
            if (not member.isfile() or member.issparse() or name in seen or len(seen) >= 258
                    or member.size < 0 or member.size > limit or (name not in required and not chunk)):
                raise ValueError('Unexpected release member')
            limit -= member.size
            seen.add(name)
            target = folder / name
            target.parent.mkdir(exist_ok=True, parents=True)
            with target.open('xb') as out:
                shutil.copyfileobj(archive.extractfile(member), out)
    if not required <= seen:
        raise ValueError('Incomplete release')
    if component == 'service':
        tests = json.loads((folder / 'tests.json').read_bytes())
        if tests != json.loads((folder / 'manifest.json').read_bytes())['tests']:
            raise ValueError('Mismatched test receipt')


def deploy(command, stream):
    action, component, revision = request(command)
    with tempfile.TemporaryDirectory(prefix='jobs-release-') as tmp:
        repo = Path(tmp) / 'source'
        folder = Path(tmp) / 'package'
        subprocess.run(['git', 'clone', '--quiet', '--depth=1', '--branch=main', REPO, repo],
                       check=True, stdin=subprocess.DEVNULL, timeout=120)
        if subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=repo).decode().strip() != revision:
            raise ValueError('Candidate must match current public main')
        receive(stream, folder, component)
        entry = ['bash', DEPLOY + 'release.sh']
        if component == 'service':
            args = ['python3', DEPLOY + 'local_build.py', 'verify']
        else:
            args = entry + ['--verify-web']
        artifact = ['--artifact', str(folder)]
        subprocess.run(args + artifact, cwd=repo, check=True, stdin=subprocess.DEVNULL, timeout=600)
        print('Verified', component, revision, flush=True)
        if action == 'activate':
            mode = 'release' if component == 'service' else '--release-web'
            subprocess.run(entry + [mode] + artifact, cwd=repo, check=True, stdin=subprocess.DEVNULL,
                           env=dict(os.environ, JOBS_RELEASE_LOCAL='1'))


if __name__ == '__main__':
    import fcntl
    os.umask(0o077)
    with Path(__file__).with_suffix('.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        deploy(os.environ.get('SSH_ORIGINAL_COMMAND', ''), sys.stdin.buffer)
