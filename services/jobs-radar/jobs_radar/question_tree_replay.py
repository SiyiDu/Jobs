"""Offline replay of two-round recognition against a labelled question set.

Reads a JSON list of questions with their expected type and details, judges
round 1 for every question and round 2 (every detail of the type) for each
question whose round-1 type agrees, through the service's configured Decisions
API, and returns metrics only. Nothing is remembered and no database is opened.

A question is {id, question, description?, control_type?, options?, kind?,
expected: {type, details: {detail: label or [labels]}}}. A label names a
choice by its description or replay label, case-insensitively; a leading "+"
is ignored. An expected detail the tree does not have is compared with the
one detail of that type whose choices it names, or skipped.
"""
from collections import defaultdict

from . import question_tree as tree
from .question_types import field_text

DISAGREEMENTS = 50


def _field(item):
    if not isinstance(item, dict) or not isinstance(item.get('question'), str) or not item['question'].strip():
        raise ValueError('question')
    expected = item.get('expected')
    if not isinstance(expected, dict) or not isinstance(expected.get('type'), str):
        raise ValueError('expected')
    options = item.get('options') or []
    if not isinstance(options, list) or any(not isinstance(option, str) for option in options):
        raise ValueError('options')
    return {'question': item['question'], 'description': item.get('description') or '', 'section': '',
            'type': str(item.get('control_type') or 'text').strip().lower() or 'text', 'options': options}


def _labels(choice):
    return {choice[1].casefold(), *(label.casefold() for label in (choice[2] if len(choice) > 2 else []))}


def _named(detail, labels):
    wanted = {str(label).strip().removeprefix('+').strip().casefold() for label in labels}
    return {choice[0] for choice in detail['choices'] if _labels(choice) & wanted}


def _expected_detail(type_id, name, labels):
    """(detail, accepted values) for an expected detail, or None to skip it."""
    details = tree.TYPES[type_id]['details']
    for detail in details:
        if detail['id'] == name:
            accepted = _named(detail, labels)
            return (detail, accepted) if accepted else None
    stated = [label for label in labels if str(label).strip().removeprefix('+').strip().casefold() != 'not stated']
    matches = [detail for detail in details if _named(detail, stated)]
    return (matches[0], _named(matches[0], labels)) if len(matches) == 1 else None


def _share(part, whole):
    return round(part / whole, 3) if whole else None


def replay(items, client):
    if not isinstance(items, list) or not items: raise ValueError('questions')
    fields = [_field(item) for item in items]
    texts = [field_text(field) for field in fields]
    types = tree.ask_types(client, sorted(set(texts)))
    rounds = defaultdict(lambda: {'questions': 0, 'agree': 0, 'agreeConfident': 0, 'confidentDisagree': 0})
    disagreements, agreed = [], []
    for item, text in zip(items, texts):
        expected = item['expected']['type']
        answer = types.get(text)
        chosen, confidence = answer if answer else (None, None)
        agree, confident = chosen == expected, confidence is not None and confidence >= tree.THRESHOLD
        for key in ('all', str(item.get('kind') or '')):
            row = rounds[key]
            row['questions'] += 1
            row['agree'] += agree
            row['agreeConfident'] += agree and confident
            row['confidentDisagree'] += confident and not agree
        if confident and not agree:
            disagreements.append({'id': item.get('id'), 'expected': expected, 'chosen': chosen,
                                  'confidence': round(confidence, 3), 'question': item['question'][:160]})
        if agree and expected in tree.TYPES:
            agreed.append((text, expected, item))
    asked = {tree.detail_text(text, type_id, detail): (text, type_id, detail)
             for text, type_id, _ in agreed for detail in tree.TYPES[type_id]['details']}
    details = tree.ask_details(client, list(asked.values())) if asked else {}
    compared = defaultdict(lambda: {'judged': 0, 'notStated': 0, 'compared': 0, 'agree': 0})
    for key, (_, type_id, detail) in asked.items():
        answer = details.get(key)
        row = compared[f"{type_id}.{detail['id']}"]
        row['judged'] += 1
        row['notStated'] += bool(answer) and answer[0] == tree.NOT_STATED
    skipped = 0
    for text, type_id, item in agreed:
        for name, labels in (item['expected'].get('details') or {}).items():
            expectation = _expected_detail(type_id, name, labels if isinstance(labels, list) else [labels])
            if not expectation:
                skipped += 1
                continue
            detail, accepted = expectation
            answer = details.get(tree.detail_text(text, type_id, detail))
            row = compared[f"{type_id}.{detail['id']}"]
            row['compared'] += 1
            row['agree'] += bool(answer) and answer[0] in accepted
    total = {key: sum(row[key] for row in compared.values()) for key in ('judged', 'notStated', 'compared', 'agree')}
    summary = lambda row: {'questions': row['questions'], 'typeAgreement': _share(row['agree'], row['questions']),
                           'agreeAtThreshold': _share(row['agreeConfident'], row['questions']),
                           'confidentDisagreements': row['confidentDisagree']}
    return {
        'policy': {'types': tree.POLICY, 'details': tree.DETAIL_POLICY, 'threshold': tree.THRESHOLD},
        'round1': summary(rounds['all']) | {'disagreementsAtThreshold': disagreements[:DISAGREEMENTS]},
        'round1ByKind': {kind: summary(row) for kind, row in sorted(rounds.items()) if kind not in ('all', '')},
        'round2': {'judged': total['judged'], 'notStatedShare': _share(total['notStated'], total['judged']),
                   'compared': total['compared'], 'detailAgreement': _share(total['agree'], total['compared']),
                   'skippedExpectations': skipped,
                   'byDetail': {name: {'judged': row['judged'], 'notStatedShare': _share(row['notStated'], row['judged']),
                                       'compared': row['compared'], 'detailAgreement': _share(row['agree'], row['compared'])}
                                for name, row in sorted(compared.items())}},
    }
