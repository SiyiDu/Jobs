"""Which supported question a form field asks, named by the Decisions API.

The extension answers the questions in question-types.json with its own code
from the Profile. This module only names which of them a field asks, whatever
its wording; a field that asks none of them, or one the model is not confident
about, has no type and goes to the answer service as before, unless the types
it is torn between all give the extension the same answer. A field's text is
judged once under one policy (model, guidance and catalog) and remembered with
its confidence, so the same question on another page or for another Profile is
not asked again. The judgment reads only the employer's question, never the
applicant's information.
"""
import hashlib
import json
import re
from pathlib import Path

import httpx

from . import decisions
from .answer_timing import after_reply
from .luna_provider import MODEL, ScreeningError, api_key

JUDGMENT = 'question_type'
# The types an unsure judgment was torn between, remembered beside it.
CANDIDATES = 'question_type_candidates'
THRESHOLD = 0.9
MAX_FIELDS = 100
MAX_OPTIONS = 40
OTHER = 'other'
CATALOG = json.loads(Path(__file__).with_name('question-types.json').read_text(encoding='utf-8'))
CHOICES = {item['id']: item['question'] for item in CATALOG['types']} | {
    OTHER: 'A question none of the other choices names.'}
RULES = {item['id'] for item in CATALOG['types'] if item['rule'] is not None}
GUIDANCE = ('You read one field of a job application form at a time and name the question it asks. '
            'Choose the choice whose question means the same as the field, whatever its wording or language. '
            "The field's description, section, control and options show what it asks. "
            "A field that adds a condition, an exception, a time frame or a second fact to a choice's question, "
            'or asks for an explanation or details, asks a different question: choose the choice that names it, or other.')
SUBJECT = 'Each question gives one form field: its question, then its description, section, control and options when it has them.'
POLICY = hashlib.sha256(json.dumps([MODEL, GUIDANCE, SUBJECT, CHOICES], sort_keys=True).encode()).hexdigest()[:16]


def field_text(field):
    """The text judged for a field, which is also its remembered input."""
    lines = ['Question: ' + field['question'].strip()]
    for label, key in (('Description', 'description'), ('Section', 'section')):
        if (field.get(key) or '').strip(): lines.append(f'{label}: ' + field[key].strip())
    lines.append('Control: ' + field['type'])
    options = [option.strip() for option in field.get('options') or [] if option.strip()]
    if options:
        shown = options[:MAX_OPTIONS]
        lines.append('Options: ' + ' | '.join(shown) + (f' | … ({len(options) - len(shown)} more)' if len(options) > len(shown) else ''))
    return '\n'.join(lines)


def fields_input(payload):
    fields = payload.get('fields') if isinstance(payload, dict) else None
    if not isinstance(fields, list) or not 1 <= len(fields) <= MAX_FIELDS: raise ValueError('fields')
    checked = []
    for item in fields:
        text = lambda key, limit, required=False: item.get(key, '') if isinstance(item.get(key, ''), str) and (
            not required or item.get(key, '').strip()) and len(item.get(key, '')) <= limit else None
        field = {'fieldId': text('fieldId', 200, True), 'question': text('question', 2000, True),
                 'description': text('description', 4000), 'section': text('section', 300), 'type': item.get('type')}
        options = item.get('options', [])
        # The control is only named to the model, so any control name is accepted.
        if (None in field.values() or not isinstance(field['type'], str) or not re.fullmatch(r'[a-z][a-z-]{0,39}', field['type'])
                or not isinstance(options, list) or len(options) > 255
                or any(not isinstance(option, str) or len(option) > 500 for option in options)):
            raise ValueError('field')
        if item.get('readParameters') is True:
            field['readParameters'] = True
        checked.append(field | {'options': options})
    if len({field['fieldId'] for field in checked}) != len(checked): raise ValueError('fieldId')
    return checked


def remembered(store, texts, judgment=JUDGMENT):
    if not texts: return {}
    with store.connect(read_only=True) as c:
        marks = ','.join('?' * len(texts))
        return {row['input']: (row['choice'], row['confidence']) if row['choice'] else None for row in c.execute(
            f'SELECT input,choice,confidence FROM decisions WHERE judgment=? AND policy=? AND input IN ({marks})',
            (judgment, POLICY, *texts))}


def unsure(answer):
    """A judgment that names a type, but below the threshold."""
    return answer is not None and answer[0] != OTHER and answer[1] < THRESHOLD


def candidates(probabilities):
    """The types an unsure judgment is torn between: the most probable ones
    that together reach the threshold, when each is a type the extension
    answers with its own rule. The extension answers the field only when they
    all give the same answer for this person; a set that includes other, or a
    type left to the answer service, names none."""
    torn, mass = [], 0.0
    for choice, probability in sorted(probabilities.items(), key=lambda item: -item[1]):
        if mass >= THRESHOLD: break
        torn.append(choice); mass += probability
    return torn if mass >= THRESHOLD and len(torn) > 1 and all(choice in RULES for choice in torn) else None


def asked_types(store):
    """{normalized question: {type}} from the confident remembered judgments, so
    a saved answer can be matched to the type of question it answered."""
    from .answer_context import normalized
    kinds = {}
    with store.connect(read_only=True) as c:
        if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decisions'").fetchone(): return kinds
        for row in c.execute('SELECT input,choice FROM decisions WHERE judgment=? AND policy=? AND choice IS NOT NULL AND choice!=? '
                             'AND confidence>=?', (JUDGMENT, POLICY, OTHER, THRESHOLD)):
            match = re.match(r'Question: (.*?)\n(?:Description|Section|Control): ', row['input'], re.S)
            if match: kinds.setdefault(normalized(match[1]), set()).add(row['choice'])
    return kinds


def recognize(store, fields, client=None):
    """{fieldId: {'type': id or None, 'confidence': number or None, 'candidates'?: [id, ...]}}.

    A type is given only at or above the threshold; the confidence is reported
    either way. An unsure field may name the candidate types it is torn
    between instead. Provider failures raise ScreeningError and remember nothing."""
    return _recognize(store, fields, client, False)


def known(store, fields):
    """recognize from remembered judgments alone: it only reads, and is None
    when a field still has to be asked."""
    return _recognize(store, fields, None, True)


def _recognize(store, fields, client, known_only):
    texts = {field['fieldId']: field_text(field) for field in fields}
    distinct = sorted(set(texts.values()))
    known = remembered(store, distinct)
    torn = remembered(store, [text for text in distinct if unsure(known.get(text))], CANDIDATES)
    # An unsure judgment remembered before its candidates were kept is asked
    # once more; the same input under the same policy is judged the same.
    missing = [text for text in distinct if text not in known or (unsure(known[text]) and text not in torn)]
    if missing and known_only:
        return None
    if missing:
        questions = [decisions.choice(f'q{index}', text, CHOICES) for index, text in enumerate(missing)]
        owned = client is None
        client = client or httpx.Client(timeout=30, trust_env=False, headers={'Authorization': 'Bearer ' + api_key()})
        try:
            rows = dict(zip(missing, decisions.answers(client, GUIDANCE, SUBJECT, questions)))
        finally:
            if owned: client.close()
        answers = {text: (row['choice'], row['confidence']) if row else None for text, row in rows.items()}
        spread = {text: (json.dumps(listed), None) if (listed := candidates(rows[text]['probabilities'])) else None
                  for text, answer in answers.items() if unsure(answer)}
        def remember():
            with store.connect(True) as c:
                decisions.remember(c, JUDGMENT, POLICY, answers)
                decisions.remember(c, CANDIDATES, POLICY, spread)
        after_reply(remember)
        known |= answers
        torn |= spread
    result = {}
    fields_by_id = {field['fieldId']: field for field in fields}
    for field_id, text in texts.items():
        choice, confidence = known.get(text) or (None, None)
        named = choice not in (None, OTHER) and confidence >= THRESHOLD
        listed = (torn.get(text) or (None,))[0] if not named else None
        result[field_id] = {'type': choice if named else None, 'confidence': confidence,
                            **({'possibleType': choice} if not named and fields_by_id[field_id].get('readParameters') and choice else {}),
                            **({'possibleDisclosure': True} if not named and choice == 'special_disclosure' else {}),
                            **({'candidates': json.loads(listed)} if listed else {})}
    return result


__all__ = ['recognize', 'known', 'asked_types', 'field_text', 'CATALOG', 'THRESHOLD', 'ScreeningError']
