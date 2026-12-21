"""Compare running code with the container and optionally the intended release."""
import argparse
import json
from pathlib import Path
from urllib.request import urlopen

from .web_bundles import backend_fingerprint


def verify(status, root, expected=None):
    fingerprint = status['backendFingerprint']
    if fingerprint != backend_fingerprint(root):
        raise RuntimeError('Running server and local code differ')
    if expected is not None and fingerprint != expected:
        raise RuntimeError('Running server differs from the intended release')
    return {'code': str(root), 'website': status['active'] or 'bundled',
            'backendFingerprint': fingerprint, 'verified': True}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--expect-backend', help='Backend fingerprint from the intended checkout')
    args = parser.parse_args()
    with urlopen('http://127.0.0.1:8796/.well-known/jobs-web-release', timeout=5) as response:
        print(json.dumps(verify(json.load(response), Path(__file__).resolve().parents[1], args.expect_backend)))
