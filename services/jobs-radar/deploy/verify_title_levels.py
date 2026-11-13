"""Compare the title-level judgment with a labeled list of titles.

The list is synthetic. Without --live nothing is sent. --live makes the provider
calls with the existing credentials; the output holds only titles from the list,
the judged level and its confidence.
"""
import argparse
import json
from pathlib import Path

import httpx

from jobs_radar import title_levels
from jobs_radar.luna_screening import api_key

CASES = Path(__file__).with_name('fixtures') / 'title-levels.json'


def load(path=CASES, choices=title_levels.LEVELS):
    cases = json.loads(Path(path).read_text())
    titles = [case['title'] for case in cases]
    if len(set(titles)) != len(titles) or any(not case['accept'] or set(case['accept']) - set(choices) for case in cases):
        raise ValueError('Invalid labeled titles')
    return cases


def compare(cases, answers, threshold=title_levels.THRESHOLD):
    """A confident choice outside the accepted ones is wrong; a choice below the
    ranking threshold is unsure whatever it is, because ranking ignores it."""
    wrong, unsure, unanswered = [], [], []
    for case in cases:
        answer = answers.get(case['title'])
        if answer is None:
            unanswered.append(case['title'])
            continue
        choice, confidence = answer
        row = {'title': case['title'], 'choice': choice, 'confidence': round(confidence, 3), 'accept': case['accept']}
        if confidence < threshold: unsure.append(row)
        elif choice not in case['accept']: wrong.append(row)
    return {'titles': len(cases), 'wrong': wrong, 'unsure': unsure, 'unanswered': unanswered}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--live', action='store_true', help='Explicitly authorize provider calls')
    args = parser.parse_args()
    cases = load()
    if not args.live:
        print(json.dumps({'titles': len(cases), 'live': False}))
        return
    with httpx.Client(timeout=90, trust_env=False, headers={'Authorization': 'Bearer ' + api_key()}) as client:
        answers = title_levels.decide(client, [case['title'] for case in cases])
    print(json.dumps({'policy': title_levels.POLICY, 'threshold': title_levels.THRESHOLD, **compare(cases, answers)},
                     ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
