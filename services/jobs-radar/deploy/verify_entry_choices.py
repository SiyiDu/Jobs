"""Compare the Profile-entry judgment with a labeled list of typed questions.

The Profile and the questions are synthetic. Without --live nothing is sent.
--live makes the provider call with the existing credentials; the output holds
only questions from the list, the chosen entry path and its confidence.

A label says which entry a field asks for, from the facts and the question
alone. It is not taken from what the extension's rules used to recognize.
"""
import argparse
import json
from datetime import date
from pathlib import Path

import httpx

from jobs_radar import decisions, entry_answers, profile_entries
from jobs_radar.luna_screening import api_key
from jobs_radar.profile_text import render_profile

CASES = Path(__file__).with_name('fixtures') / 'entry-choices.json'
OTHER = {entry_answers.WRITE, entry_answers.MISSING}


def load(path=CASES):
    data = json.loads(Path(path).read_text())
    today = date.fromisoformat(data['today'])
    items = profile_entries.entries(data['profile'], today)
    paths = {item['path'] for item in items}
    questions = [case['question'] for case in data['cases']]
    if len(set(questions)) != len(questions) or any(
            not case['accept'] or set(case['accept']) - paths - OTHER or case['type'] not in entry_answers.TYPES
            for case in data['cases']):
        raise ValueError('Invalid labeled questions')
    return data, items, today


def fields(data):
    return [{'fieldId': f'q{index}', 'question': case['question'], 'description': '', 'type': case['type'],
             'required': True, 'options': []} for index, case in enumerate(data['cases'])]


def compare(data, items, answers):
    """A confident choice outside the accepted ones is wrong; a choice below
    the threshold is unsure whatever it is, because the field is then left."""
    wrong, unsure, unanswered = [], [], []
    for case, answer in zip(data['cases'], answers):
        if answer is None:
            unanswered.append(case['question'])
            continue
        value, confidence = answer
        chosen = value if value in OTHER else items[int(value[1:])]['path']
        row = {'question': case['question'], 'chosen': chosen, 'confidence': round(confidence, 3), 'accept': case['accept']}
        if confidence < entry_answers.THRESHOLD: unsure.append(row)
        elif chosen not in case['accept']: wrong.append(row)
    return {'questions': len(data['cases']), 'wrong': wrong, 'unsure': unsure, 'unanswered': unanswered}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--live', action='store_true', help='Explicitly authorize provider calls')
    args = parser.parse_args()
    data, items, today = load()
    if not args.live:
        print(json.dumps({'questions': len(data['cases']), 'entries': len(items), 'live': False}))
        return
    subject = json.dumps({'profile': render_profile(data['profile'], today), 'today': data['today']}, ensure_ascii=False)
    questions = [entry_answers.question(field, items, data['profile'], today) for field in fields(data)]
    with httpx.Client(timeout=90, trust_env=False, headers={'Authorization': 'Bearer ' + api_key()}) as client:
        answers = decisions.ask(client, entry_answers.GUIDANCE, subject, questions)
    print(json.dumps({'threshold': entry_answers.THRESHOLD, **compare(data, items, answers)}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
