"""Read-only check that the HTTP process serves this container's Python code."""
import json
from pathlib import Path
from urllib.request import urlopen

from .web_bundles import backend_fingerprint


def verify(status, root):
    if status['backendFingerprint'] != backend_fingerprint(root):
        raise RuntimeError('Running server and local code differ')
    return {'code': str(root), 'website': status['active'] or 'bundled', 'verified': True}


if __name__ == '__main__':
    with urlopen('http://127.0.0.1:8796/.well-known/jobs-web-release', timeout=5) as response:
        print(json.dumps(verify(json.load(response), Path(__file__).resolve().parents[1])))
