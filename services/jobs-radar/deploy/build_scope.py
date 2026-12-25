"""Pick private build jobs from the change since the last published candidate."""
import json
import re
import subprocess
import sys

ALL = ['extension', 'service', 'web']


def components(paths):
    selected = set()
    for path in paths:
        if path == 'services/jobs-radar/config/operation-policy.md':
            # Loaded by operation_policy.py at startup, not developer documentation.
            selected.add('service')
            continue
        if path.endswith('.md') or path.startswith('.github/') or path == '.gitignore':
            continue
        if path in {'scripts/setup.mjs', 'package.json'}:
            # Local environment tooling changes don't ship in server artifacts.
            continue
        if path.startswith('extensions/speedyapply-local/'):
            selected.add('extension')
        elif path.startswith('services/jobs-radar/'):
            rel = path.removeprefix('services/jobs-radar/')
            if rel in {'deploy/vendor_dependency.mjs', 'deploy/check_clients.mjs'}:
                return ALL
            if rel.startswith(('contracts/', 'scripts/', 'config/')) or rel.endswith('.json') and (
                    rel.startswith('jobs_radar/') or rel.startswith('web/package')):
                return ALL
            if rel.startswith(('web/', 'deploy/web_release.mjs')):
                selected.add('web')
            else:
                selected.add('service')
        elif path.startswith('scripts/'):
            selected.add('service')
        else:
            return ALL
    return sorted(selected)


def plan(base):
    if not re.fullmatch('[0-9a-f]{40}', base) or subprocess.run(
            ['git', 'merge-base', '--is-ancestor', base, 'HEAD']).returncode:
        return ALL
    paths = subprocess.check_output(['git', 'diff', '--name-only', '--no-renames', '-z', base, 'HEAD'])
    return components(filter(None, paths.decode().split('\0')))


if __name__ == '__main__':
    print(json.dumps(plan(sys.argv[1]), separators=(',', ':')))
