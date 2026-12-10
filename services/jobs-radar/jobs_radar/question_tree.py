"""Two-round question recognition by the Decisions API, behind a server switch.

While the switch is off (the default), question_types.py names the question
each field asks, as before. While it is on, round 1 names the type of question
among the types of question-tree.json and other, and round 2 judges the details
of that type that decide which existing rule answers it (which part, which
time, which country...); every detail can be not stated. Choices of a detail
that lead to the same existing type, whatever the other details are and as
the extension applies it to the field, form one group, and a detail's
confidence is its group's probability, so a judgment split between such
choices (a part not stated or the full name, now or in the future, veteran or
protected veteran when the options name protected veterans) is not
uncertain. A field is named only when the type and every deciding detail are
at least THRESHOLD. Its type and details then name one type of
question-types.json, so the extension answers it with that type's existing
rule, or none, so it goes to the answer service. The reply has the same shape
in both modes.

Each round is judged once per field text and policy and remembered under its
own judgment, apart from the single-round judgments, so switching back and
forth keeps both sets of records. Only the employer's question, description,
section, control and option labels are judged, never the applicant's
information. The switch is a service setting read on every request: the
`question-tree on|off` command changes it without a release or an extension
update.
"""
import hashlib
import json
import re
import time
from itertools import product
from pathlib import Path

import httpx

from . import decisions, question_types
from .answer_timing import after_reply
from .luna_screening import MODEL, ScreeningError, api_key

SWITCH = 'question_tree'
TYPE_JUDGMENT = 'question_tree'
DETAIL_JUDGMENT = 'question_tree_detail'
THRESHOLD = question_types.THRESHOLD
OTHER = 'other'
NOT_STATED = 'not_stated'
BATCH = 100
PROTECTED = re.compile(r'\bprotected veterans?\b', re.I)
TREE = json.loads(Path(__file__).with_name('question-tree.json').read_text(encoding='utf-8'))
TYPES = {item['id']: item for item in TREE['types']}
CHOICES = {item['id']: item['question'] for item in TREE['types']} | {
    OTHER: 'A question none of the other choices names, a question that asks two things, or a request for an explanation or details.'}
GUIDANCE = ('You read one field of a job application form at a time and name the type of question it asks. '
            'Choose the choice whose description covers what the field asks, whatever its wording or language. '
            "The field's description, section, control and options show what it asks. "
            'Which part, time, country or form of it the field asks for is judged separately, so such a field belongs to its type. '
            "A type covers the applicant's current information as its description states. A field that asks for more "
            'is other: a previous or former email, phone number, address or name; the names, dates or details behind a '
            'yes-or-no question; how the applicant prefers to be contacted; or a second question besides its type, '
            'such as a date or an explanation.')
SUBJECT = question_types.SUBJECT
DETAIL_GUIDANCE = ('You read one field of a job application form and the type of question it asks, and judge one thing '
                   'about what the field asks. Choose the choice the field states through its question, description, '
                   'section, control and options. When the field does not state it, choose not stated.')
DETAIL_SUBJECT = 'Each question gives one form field, the type of question it asks, and what to judge about it.'
POLICY = hashlib.sha256(json.dumps([MODEL, GUIDANCE, SUBJECT, CHOICES], sort_keys=True).encode()).hexdigest()[:16]


def enabled(store):
    """Whether two-round recognition is on. Off when never set."""
    with store.connect(read_only=True) as c:
        if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='service_switches'").fetchone(): return False
        row = c.execute('SELECT enabled FROM service_switches WHERE name=?', (SWITCH,)).fetchone()
    return bool(row and row['enabled'])


def set_enabled(store, on):
    with store.connect(True) as c:
        c.execute('CREATE TABLE IF NOT EXISTS service_switches(name TEXT PRIMARY KEY,'
                  'enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),changed REAL NOT NULL)')
        c.execute('INSERT OR REPLACE INTO service_switches VALUES(?,?,?)', (SWITCH, int(bool(on)), time.time()))


def _values(value):
    return value if isinstance(value, list) else [value]


def deciding(type_id):
    """The details whose values the type's existing rule depends on."""
    used = {name for when, _ in TYPES[type_id]['maps'] for name in when}
    return [detail for detail in TYPES[type_id]['details'] if detail['id'] in used]


def mapped(type_id, values):
    """The question-types.json type for this type and detail values, or None."""
    for when, target in TYPES[type_id]['maps']:
        if all(values.get(name) in _values(value) for name, value in when.items()): return target
    return None


def applied(target, options=()):
    """The type the extension applies a mapped type as for a field with these
    options: it answers a veteran question whose options name protected
    veterans with the protected-veteran rule (profile-answers.js)."""
    if target == 'veteran' and any(PROTECTED.search(option) for option in options): return 'protected_veteran'
    return target


def groups(type_id, detail, options=()):
    """The detail's choices grouped by where they lead: choices of one group
    lead to the same existing type, as the extension applies it for a field
    with these options, whatever the other deciding details are."""
    others = [other for other in deciding(type_id) if other['id'] != detail['id']]
    combinations = list(product(*([choice[0] for choice in other['choices']] for other in others)))
    found = {}
    for value, *_ in detail['choices']:
        leads = tuple(applied(mapped(type_id, {detail['id']: value, **{other['id']: chosen for other, chosen in zip(others, combination)}}),
                              options) for combination in combinations)
        found.setdefault(leads, []).append(value)
    return list(found.values())


def grouped(type_id, detail, row, options=()):
    """(choice, confidence) from a round-2 answer {'choice', 'confidence',
    'probabilities'} for a field with these options: the most probable group
    of choices, its most probable choice, and the group's probability."""
    if row is None: return None
    probabilities = row['probabilities']
    mass = lambda group: sum(probabilities.get(value, 0.0) for value in group)
    best = max(groups(type_id, detail, options), key=mass)
    return max(best, key=lambda value: probabilities.get(value, 0.0)), round(min(mass(best), 1.0), 6)


# What round 2 shows the model, and the groups its stored confidence is
# computed over; the replay labels are not part of it.
_SHOWN = [[item['id'], item['question'], [[detail['id'], detail['question'], [choice[:2] for choice in detail['choices']]]
                                          for detail in item['details']]] for item in TREE['types']]
_GROUPS = {type_id: {detail['id']: groups(type_id, detail) for detail in deciding(type_id)} for type_id in TYPES}
DETAIL_POLICY = hashlib.sha256(json.dumps([MODEL, DETAIL_GUIDANCE, DETAIL_SUBJECT, _SHOWN, _GROUPS, PROTECTED.pattern],
                                          sort_keys=True).encode()).hexdigest()[:16]


def detail_text(text, type_id, detail):
    """The text judged for one detail of a field, which is also its remembered input."""
    return f"{text}\nType: {TYPES[type_id]['question']}\nJudge: {detail['question']}"


def _detail_choices(detail):
    return {choice[0]: choice[1] for choice in detail['choices']}


def _remembered(store, judgment, policy, inputs):
    known = {}
    with store.connect(read_only=True) as c:
        for start in range(0, len(inputs), 500):
            part = inputs[start:start + 500]
            marks = ','.join('?' * len(part))
            known |= {row['input']: (row['choice'], row['confidence']) if row['choice'] else None for row in c.execute(
                f'SELECT input,choice,confidence FROM decisions WHERE judgment=? AND policy=? AND input IN ({marks})',
                (judgment, policy, *part))}
    return known


def ask_rows(client, guidance, subject, questions):
    """{input: {'choice', 'confidence', 'probabilities'} or None} for [(input, choices)], BATCH questions per request."""
    rows = {}
    for start in range(0, len(questions), BATCH):
        part = questions[start:start + BATCH]
        asked = [decisions.choice(f'q{index}', text, choices) for index, (text, choices) in enumerate(part)]
        rows |= dict(zip((text for text, _ in part), decisions.answers(client, guidance, subject, asked)))
    return rows


def ask_batched(client, guidance, subject, questions):
    """{input: (choice, confidence) or None} for [(input, choices)]."""
    return {text: (row['choice'], row['confidence']) if row else None
            for text, row in ask_rows(client, guidance, subject, questions).items()}


def ask_types(client, texts):
    return ask_batched(client, GUIDANCE, SUBJECT, [(text, CHOICES) for text in texts])


def ask_detail_rows(client, items):
    """{detail input: answer row} for [(field text, type id, detail)]."""
    return ask_rows(client, DETAIL_GUIDANCE, DETAIL_SUBJECT,
                    [(detail_text(text, type_id, detail), _detail_choices(detail)) for text, type_id, detail in items])


def ask_details(client, items, options=None):
    """{detail input: grouped answer} for [(field text, type id, deciding detail)]
    and the options of each field text."""
    rows = ask_detail_rows(client, items)
    answers = {}
    for text, type_id, detail in items:
        key = detail_text(text, type_id, detail)
        answers[key] = grouped(type_id, detail, rows.get(key), (options or {}).get(text, ()))
    return answers


def _judged(store, judgment, policy, inputs, ask):
    known = _remembered(store, judgment, policy, inputs)
    missing = [text for text in inputs if text not in known]
    if missing:
        answers = ask(missing)
        def remember():
            with store.connect(True) as c:
                decisions.remember(c, judgment, policy, answers)
        after_reply(remember)
        known |= answers
    return known


def _confident(answer):
    return answer is not None and answer[1] >= THRESHOLD


def named(answer):
    """The tree type a round-1 answer names with confidence, or None."""
    return answer[0] if _confident(answer) and answer[0] != OTHER else None


def outcome(text, answer, details):
    """(question-types.json type or None, lowest confidence or None) for a field
    text, from its round-1 answer and the round-2 answers {detail input: answer}."""
    confidence = answer[1] if answer else None
    type_id = named(answer)
    if type_id is None: return None, confidence
    values = {}
    for detail in deciding(type_id):
        judged = details.get(detail_text(text, type_id, detail))
        confidence = min(confidence, judged[1]) if judged else None
        if not _confident(judged): return None, confidence
        values[detail['id']] = judged[0]
    return mapped(type_id, values), confidence


class _Unjudged(Exception):
    pass


def recognize(store, fields, client=None):
    """{fieldId: {'type': question-types.json id or None, 'confidence': lowest confidence or None}}.

    Provider failures raise ScreeningError; a round already answered stays remembered."""
    return _recognize(store, fields, client, False)


def known(store, fields):
    """recognize from remembered judgments alone: it only reads, and is None
    when a field still has to be asked."""
    return _recognize(store, fields, None, True)


def _recognize(store, fields, client, known_only):
    texts = {field['fieldId']: question_types.field_text(field) for field in fields}
    options = {texts[field['fieldId']]: field.get('options') or [] for field in fields}
    owned = client is None

    def provider():
        nonlocal client
        if known_only: raise _Unjudged()
        if client is None: client = httpx.Client(timeout=30, trust_env=False, headers={'Authorization': 'Bearer ' + api_key()})
        return client
    try:
        types = _judged(store, TYPE_JUDGMENT, POLICY, sorted(set(texts.values())), lambda missing: ask_types(provider(), missing))
        wanted = {detail_text(text, type_id, detail): (text, type_id, detail)
                  for text, answer in types.items() if (type_id := named(answer)) for detail in deciding(type_id)}
        details = _judged(store, DETAIL_JUDGMENT, DETAIL_POLICY, sorted(wanted),
                          lambda missing: ask_details(provider(), [wanted[text] for text in missing], options)) if wanted else {}
    except _Unjudged:
        return None
    finally:
        if owned and client is not None: client.close()
    result = {}
    for field_id, text in texts.items():
        target, confidence = outcome(text, types.get(text), details)
        result[field_id] = {'type': target, 'confidence': confidence}
    return result


def asked_types(store):
    """{normalized question: {type}} from the confident remembered round-1 judgments."""
    from .answer_context import normalized
    kinds = {}
    with store.connect(read_only=True) as c:
        if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decisions'").fetchone(): return kinds
        for row in c.execute('SELECT input,choice FROM decisions WHERE judgment=? AND policy=? AND choice IS NOT NULL AND choice!=? '
                             'AND confidence>=?', (TYPE_JUDGMENT, POLICY, OTHER, THRESHOLD)):
            match = re.match(r'Question: (.*?)\n(?:Description|Section|Control): ', row['input'], re.S)
            if match: kinds.setdefault(normalized(match[1]), set()).add(row['choice'])
    return kinds


def recognize_active(store, fields, client=None):
    """The recognition of the mode the switch selects."""
    return (recognize if enabled(store) else question_types.recognize)(store, fields, client)


def known_active(store, fields):
    """What the selected mode already remembers, or None when a field still has to be asked."""
    return (known if enabled(store) else question_types.known)(store, fields)


def asked_types_active(store):
    return (asked_types if enabled(store) else question_types.asked_types)(store)


__all__ = ['recognize', 'recognize_active', 'asked_types_active', 'enabled', 'set_enabled', 'mapped', 'deciding', 'applied',
           'groups', 'grouped', 'outcome', 'TREE', 'THRESHOLD', 'ScreeningError']
