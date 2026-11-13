"""Compare the title family judgment with a labeled list of titles.

The list is synthetic. Without --live nothing is sent. --live makes the provider
calls with the existing credentials; the output holds only titles from the list,
the judged family and its confidence.
"""
import argparse
import json
from pathlib import Path

import httpx

from jobs_radar import title_families
from jobs_radar.luna_screening import api_key
from jobs_radar.role_families import FAMILIES
from verify_title_levels import compare, load as load_cases

CASES = Path(__file__).with_name('fixtures') / 'role-families.json'


def load(path=CASES):
    return load_cases(path, FAMILIES)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--live', action='store_true', help='Explicitly authorize provider calls')
    args = parser.parse_args()
    cases = load()
    if not args.live:
        print(json.dumps({'titles': len(cases), 'live': False}))
        return
    with httpx.Client(timeout=90, trust_env=False, headers={'Authorization': 'Bearer ' + api_key()}) as client:
        answers = title_families.decide(client, [case['title'] for case in cases])
    print(json.dumps({'policy': title_families.POLICY, 'threshold': title_families.THRESHOLD,
                      **compare(cases, answers, title_families.THRESHOLD)}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
