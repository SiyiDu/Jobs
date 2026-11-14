"""Offline replay of question recognition against a labelled question set.

Reads a JSON list of labelled questions and judges each one through the
service's configured Decisions API in both modes: two-round recognition
(question_tree.py) and the single round that runs while the switch is off
(question_types.py). Returns metrics only; nothing is remembered and no
database is opened.

A question is {id, question, description?, control_type?, options?, kind?,
expected: {type, details: {detail: label or [labels]}}}. A label names a
choice by its description or replay label, case-insensitively; a leading "+"
is ignored. An expected detail the tree does not have is compared with the
one detail of that type whose choices it names, or skipped.

round1 and round2 compare the tree's judgments with the labels; round 2 is
scored on every detail of a type that round 1 named as labelled. final
compares where each mode sends the field: the existing type whose rule fills
it, or the answer service (null). The expected final type is the label's type
and details through the tree's maps, as the live service maps a judgment; it
is undetermined when a deciding detail the label leaves out leads to
different types. A final result that differs is one of: moreAsked (the answer
service where code was expected: asked, never wrong), codeNotExpected (code
where the answer service was expected) or differentCode (code of another
type: a possible wrong fill). Details that differ but reach the same final
type agree, and a final type counts as the type the extension applies it as
(applied). treeAskedSingleFilled lists every field the tree asks while the
single round fills it as labelled, with where the tree stopped: the type, a
deciding detail (its group's confidence and the most probable choices) or the
map. A field whose label is exactly one the extension answers by itself never
reaches recognition: final counts it apart (exactLabels).

compare needs no labels: it judges {id, question, description?, control_type?,
options?} in both modes and reports where their final results differ.
"""
import json
import re
import unicodedata
from collections import Counter, defaultdict
from itertools import product
from pathlib import Path

from . import question_tree as tree
from . import question_types

DISAGREEMENTS = 60
DIFFERENCES = 80
# Existing types whose rule fills exactly as the type the tree names.
SAME = {'current_school': 'school'}
RULES = {item['id']: item['rule'] for item in question_types.CATALOG['types']}
OUTCOMES = ('agree', 'moreAsked', 'codeNotExpected', 'differentCode', 'undetermined')
# The extension answers a veteran question whose options name protected veterans
# with the protected-veteran rule (profile-answers.js).
PROTECTED = re.compile(r'\bprotected veterans?\b', re.I)
# Labels the extension answers by itself, read as profile-answers.js classify()
# reads them; such a field is never sent for recognition.
LOCAL_FIELDS = frozenset(json.loads(Path(__file__).with_name('answer-vocabulary.json').read_text(encoding='utf-8'))['localFields'])
DIFFERENT = ('singleCodeTreeAsks', 'treeCodeSingleAsks', 'differentCode')


def _question(item):
    if not isinstance(item, dict) or not isinstance(item.get('question'), str) or not item['question'].strip():
        raise ValueError('question')
    options = item.get('options') or []
    if not isinstance(options, list) or any(not isinstance(option, str) for option in options):
        raise ValueError('options')
    return {'question': item['question'], 'description': item.get('description') or '', 'section': '',
            'type': str(item.get('control_type') or 'text').strip().lower() or 'text', 'options': options}


def _field(item):
    field = _question(item)
    expected = item.get('expected')
    if not isinstance(expected, dict) or not isinstance(expected.get('type'), str):
        raise ValueError('expected')
    return field


def _caption(text):
    text = re.sub(r'\s+', ' ', unicodedata.normalize('NFKC', str(text or '')).lower().replace('\u2019', "'").replace('\u2018', "'")).strip()
    text = re.sub(r'\s*\((?:optional|required)\)([?:.]?)$', r'\1', re.sub(r'[\s*\u2731]+$', '', text))
    return re.sub(r'[\s*\u2731?:.]+$', '', text)


def exact_label(item):
    """Whether the extension answers the field by its exact label, without recognition."""
    label, description = _caption(item.get('question')), _caption(item.get('description'))
    return label in LOCAL_FIELDS and description in ('', label)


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


def _expectations(item):
    """[(detail, accepted values)] for the label's details the tree can compare, and how many it cannot."""
    found, skipped = [], 0
    type_id = item['expected']['type']
    for name, labels in (item['expected'].get('details') or {}).items():
        expectation = _expected_detail(type_id, name, labels if isinstance(labels, list) else [labels])
        if expectation: found.append(expectation)
        else: skipped += 1
    return found, skipped


def expected_final(item):
    """The final types the label allows (None is the answer service), or None when undetermined."""
    type_id = item['expected']['type']
    if type_id not in tree.TYPES: return {None}
    given = {detail['id']: accepted for detail, accepted in _expectations(item)[0]}
    deciding = tree.deciding(type_id)
    values = [sorted(given.get(detail['id']) or {choice[0] for choice in detail['choices']}) for detail in deciding]
    finals = {tree.mapped(type_id, dict(zip((detail['id'] for detail in deciding), combo))) for combo in product(*values)}
    left_out = any(detail['id'] not in given for detail in deciding)
    return None if left_out and len(finals) > 1 else finals


def applied(final, item):
    """The type the extension applies a final type as for this field."""
    if final == 'veteran' and any(PROTECTED.search(option) for option in item.get('options') or []): return 'protected_veteran'
    return final


def single_final(answer):
    """Where the single round sends a field: its type when named with confidence and given a rule."""
    if not answer or answer[1] < question_types.THRESHOLD or answer[0] == question_types.OTHER: return None
    return SAME.get(answer[0], answer[0]) if RULES.get(answer[0]) is not None else None


def _pair(row):
    return (row['choice'], row['confidence']) if row else None


def _top(row, count=3):
    if not row: return []
    ranked = sorted(row['probabilities'].items(), key=lambda item: -item[1])[:count]
    return [[choice, round(probability, 3)] for choice, probability in ranked]


def _stuck(text, row, rows, grouped):
    """Where the tree's result for a field was decided: an unsure type, an unsure
    deciding detail, or the map from its confident details."""
    type_id = tree.named(_pair(row))
    if type_id is None: return {'at': 'type'}
    values = {}
    for detail in tree.deciding(type_id):
        key = tree.detail_text(text, type_id, detail)
        answer = grouped.get(key)
        if not answer or answer[1] < tree.THRESHOLD:
            return {'at': 'detail', 'detail': f"{type_id}.{detail['id']}", 'choice': answer[0] if answer else None,
                    'groupConfidence': round(answer[1], 3) if answer else None, 'top': _top(rows.get(key))}
        values[detail['id']] = answer[0]
    return {'at': 'map', 'details': values}


def _round_one(client, unique):
    """Round-1 and single-round answer rows for each field text."""
    return (tree.ask_rows(client, tree.GUIDANCE, tree.SUBJECT, [(text, tree.CHOICES) for text in unique]),
            tree.ask_rows(client, question_types.GUIDANCE, question_types.SUBJECT, [(text, question_types.CHOICES) for text in unique]))


def _deciding_asked(unique, types):
    return {tree.detail_text(text, type_id, detail): (text, type_id, detail)
            for text in unique if (type_id := tree.named(types.get(text))) for detail in tree.deciding(type_id)}


def _policy():
    return {'types': tree.POLICY, 'details': tree.DETAIL_POLICY, 'single': question_types.POLICY, 'threshold': tree.THRESHOLD}


def _difference(tree_final, single):
    if tree_final == single: return 'sameCode' if tree_final else 'bothAsk'
    if tree_final is None: return 'singleCodeTreeAsks'
    return 'treeCodeSingleAsks' if single is None else 'differentCode'


def compare(items, client):
    """Where each mode finally sends every field of an unlabelled question list."""
    if not isinstance(items, list) or not items: raise ValueError('questions')
    texts = [question_types.field_text(_question(item)) for item in items]
    exact = [exact_label(item) for item in items]
    unique = sorted({text for text, skip in zip(texts, exact) if not skip})
    type_rows, single_rows = _round_one(client, unique) if unique else ({}, {})
    types = {text: _pair(row) for text, row in type_rows.items()}
    singles = {text: _pair(row) for text, row in single_rows.items()}
    asked = _deciding_asked(unique, types)
    detail_rows = tree.ask_detail_rows(client, list(asked.values())) if asked else {}
    grouped = {key: tree.grouped(type_id, detail, detail_rows.get(key)) for key, (_, type_id, detail) in asked.items()}
    counts, jobs, differences, labels = Counter(), Counter(), [], []
    for item, text, skip in zip(items, texts, exact):
        weight = item.get('distinct_job_count')
        weight = weight if isinstance(weight, int) and not isinstance(weight, bool) else None
        if skip:
            labels.append({'id': item.get('id'), 'question': item['question'][:160]})
            continue
        tree_final = applied(tree.outcome(text, types.get(text), grouped)[0], item)
        single, single_type = singles.get(text), applied(single_final(singles.get(text)), item)
        kind = _difference(tree_final, single_type)
        counts[kind] += 1
        if weight is not None: jobs[kind] += weight
        if kind in DIFFERENT:
            answer = types.get(text)
            differences.append({
                'id': item.get('id'), 'difference': kind, 'jobs': weight, 'question': item['question'][:200],
                'description': (item.get('description') or '')[:200], 'control': item.get('control_type'),
                'options': (item.get('options') or [])[:12],
                'single': {'type': single[0] if single else None, 'confidence': round(single[1], 3) if single else None,
                           'final': single_type},
                'tree': {'type': answer[0] if answer else None, 'confidence': round(answer[1], 3) if answer else None,
                         'top': _top(type_rows.get(text)), 'final': tree_final,
                         'route': _stuck(text, type_rows.get(text), detail_rows, grouped)}})
    differences.sort(key=lambda row: (DIFFERENT.index(row['difference']), -(row['jobs'] or 0)))
    compared = len(items) - len(labels)
    return {'policy': _policy(), 'questions': len(items), 'exactLabels': {'questions': len(labels), 'items': labels},
            'compared': compared, 'same': counts['sameCode'] + counts['bothAsk'], 'sameCode': counts['sameCode'],
            'bothAsk': counts['bothAsk'], **{kind: counts[kind] for kind in DIFFERENT},
            'jobs': {kind: jobs[kind] for kind in ('sameCode', 'bothAsk', *DIFFERENT)} if jobs else None,
            'differences': differences}


def outcome_of(final, expected):
    if expected is None: return 'undetermined'
    if final in expected: return 'agree'
    if final is None: return 'moreAsked'
    return 'codeNotExpected' if expected == {None} else 'differentCode'


def _share(part, whole):
    return round(part / whole, 3) if whole else None


def _finals(rows):
    counts = Counter(rows)
    decided = len(rows) - counts['undetermined']
    return {'questions': len(rows), **{name: counts[name] for name in OUTCOMES}, 'agreeShare': _share(counts['agree'], decided)}


def replay(items, client):
    if not isinstance(items, list) or not items: raise ValueError('questions')
    texts = [question_types.field_text(_field(item)) for item in items]
    unique = sorted(set(texts))
    type_rows, single_rows = _round_one(client, unique)
    types = {text: _pair(row) for text, row in type_rows.items()}
    singles = {text: _pair(row) for text, row in single_rows.items()}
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
    # Round 2: every detail of a type named as labelled (scored), and the deciding
    # details of every type named with confidence (the final result, as live).
    scored = {tree.detail_text(text, type_id, detail): (text, type_id, detail)
              for text, type_id, _ in agreed for detail in tree.TYPES[type_id]['details']}
    final_asked = _deciding_asked(unique, types)
    asked = scored | final_asked
    detail_rows = tree.ask_detail_rows(client, list(asked.values())) if asked else {}
    details = {key: _pair(row) for key, row in detail_rows.items()}
    grouped = {key: tree.grouped(type_id, detail, detail_rows.get(key)) for key, (_, type_id, detail) in final_asked.items()}
    compared = defaultdict(lambda: {'judged': 0, 'notStated': 0, 'compared': 0, 'agree': 0})
    for key, (_, type_id, detail) in scored.items():
        answer = details.get(key)
        row = compared[f"{type_id}.{detail['id']}"]
        row['judged'] += 1
        row['notStated'] += bool(answer) and answer[0] == tree.NOT_STATED
    skipped, detail_disagreements = 0, []
    finals = {'tree': [], 'single': []}
    by_kind = {'tree': defaultdict(list), 'single': defaultdict(list)}
    pairs, differences, tree_asked, labels = Counter(), [], [], []
    for item, text in zip(items, texts):
        expected = expected_final(item)
        tree_final = applied(tree.outcome(text, types.get(text), grouped)[0], item)
        single_final_type = applied(single_final(singles.get(text)), item)
        result = {'tree': outcome_of(tree_final, expected), 'single': outcome_of(single_final_type, expected)}
        if exact_label(item):
            labels.append({'id': item.get('id'), 'question': item['question'][:160], 'tree': result['tree'], 'single': result['single']})
            result = None
        for mode in ('tree', 'single') if result else ():
            finals[mode].append(result[mode])
            by_kind[mode][str(item.get('kind') or '')].append(result[mode])
        if result: pairs[f"{result['tree']}/{result['single']}"] += 1
        if result and {'codeNotExpected', 'differentCode'} & set(result.values()):
            differences.append({'id': item.get('id'), 'kind': item.get('kind'), 'question': item['question'][:160],
                                'expected': sorted(expected, key=str) if expected else None,
                                'tree': {'final': tree_final, 'outcome': result['tree'],
                                         'type': (types.get(text) or (None,))[0]},
                                'single': {'final': single_final_type, 'outcome': result['single'],
                                           'type': (singles.get(text) or (None,))[0]}})
        if result == {'tree': 'moreAsked', 'single': 'agree'}:
            single = singles.get(text)
            tree_asked.append({'id': item.get('id'), 'kind': item.get('kind'), 'question': item['question'][:160],
                               'expected': sorted(expected, key=str), 'labelDetails': item['expected'].get('details') or {},
                               'single': {'type': single[0], 'confidence': round(single[1], 3)},
                               'tree': {'type': (types.get(text) or (None,))[0],
                                        'confidence': round(types[text][1], 3) if types.get(text) else None,
                                        'top': _top(type_rows.get(text))},
                               'stuck': _stuck(text, type_rows.get(text), detail_rows, grouped)})
        if item['expected']['type'] in tree.TYPES and (types.get(text) or (None,))[0] == item['expected']['type']:
            found, missed = _expectations(item)
            skipped += missed
            for detail, accepted in found:
                answer = details.get(tree.detail_text(text, item['expected']['type'], detail))
                row = compared[f"{item['expected']['type']}.{detail['id']}"]
                row['compared'] += 1
                matched = bool(answer) and answer[0] in accepted
                row['agree'] += matched
                if not matched:
                    detail_disagreements.append({
                        'id': item.get('id'), 'detail': f"{item['expected']['type']}.{detail['id']}", 'expected': sorted(accepted),
                        'chosen': answer[0] if answer else None, 'confidence': round(answer[1], 3) if answer else None,
                        'finalAgrees': result['tree'] == 'agree' if result else None, 'question': item['question'][:120]})
    total = {key: sum(row[key] for row in compared.values()) for key in ('judged', 'notStated', 'compared', 'agree')}
    summary = lambda row: {'questions': row['questions'], 'typeAgreement': _share(row['agree'], row['questions']),
                           'agreeAtThreshold': _share(row['agreeConfident'], row['questions']),
                           'confidentDisagreements': row['confidentDisagree']}
    return {
        'policy': _policy(),
        'round1': summary(rounds['all']) | {'disagreementsAtThreshold': disagreements[:DISAGREEMENTS]},
        'round1ByKind': {kind: summary(row) for kind, row in sorted(rounds.items()) if kind not in ('all', '')},
        'round2': {'judged': total['judged'], 'notStatedShare': _share(total['notStated'], total['judged']),
                   'compared': total['compared'], 'detailAgreement': _share(total['agree'], total['compared']),
                   'skippedExpectations': skipped,
                   'byDetail': {name: {'judged': row['judged'], 'notStatedShare': _share(row['notStated'], row['judged']),
                                       'compared': row['compared'], 'detailAgreement': _share(row['agree'], row['compared'])}
                                for name, row in sorted(compared.items())},
                   'disagreements': detail_disagreements[:DISAGREEMENTS]},
        'final': {mode: _finals(finals[mode]) | {'byKind': {kind: _finals(rows) for kind, rows in sorted(by_kind[mode].items()) if kind}}
                  for mode in ('tree', 'single')}
                 | {'pairs': dict(sorted(pairs.items())), 'differences': differences[:DIFFERENCES],
                    'treeAskedSingleFilled': tree_asked, 'exactLabels': {'questions': len(labels), 'items': labels}},
    }
