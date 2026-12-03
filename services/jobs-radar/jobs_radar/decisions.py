"""Closed-choice judgments by the Decisions API, remembered by their exact input.

A judgment is asked once for each input under one policy: its wording and the
model. The stored answer keeps the model's confidence, so each reader applies
its own threshold and can change it without asking again. A question the model
refuses or answers outside its choices is stored without a choice, so it is not
asked again under the same policy.
"""
import math
import time

from .decision_answers import ENDPOINT
from .luna_screening import MODEL, ScreeningError, provider_json

MAX_QUESTIONS = 400


def choice(name, instructions, choices):
    return {'type': 'choice', 'name': name, 'instructions': instructions,
            'choices': [{'value': value, 'description': description} for value, description in choices.items()]}


def ask(client, guidance, subject, questions):
    """Answers in question order as (choice, confidence), or None for a
    question without a usable answer. Provider failures raise ScreeningError."""
    return [(answer['choice'], answer['confidence']) if answer else None
            for answer in answers(client, guidance, subject, questions)]


def probabilities(row, allowed, chosen, confidence):
    """{choice: probability} as returned; only the chosen one when absent or invalid."""
    values = {}
    for item in row.get('probabilities') or ():
        value, probability = (item.get('value'), item.get('probability')) if isinstance(item, dict) else (None, None)
        if (value not in allowed or value in values or not isinstance(probability, (int, float))
                or isinstance(probability, bool) or not math.isfinite(probability) or not 0 <= probability <= 1):
            return {chosen: confidence}
        values[value] = float(probability)
    return values or {chosen: confidence}


def answers(client, guidance, subject, questions):
    """Like ask, as {'choice', 'confidence', 'probabilities'} or None."""
    if not 1 <= len(questions) <= MAX_QUESTIONS: raise ScreeningError('batch_limit')
    body = provider_json(client, ENDPOINT, {
        'model': MODEL, 'questions': questions,
        'input': [{'role': 'developer', 'content': guidance}, {'role': 'user', 'content': subject}]})
    rows = body.get('answers') if isinstance(body, dict) else None
    if not isinstance(rows, list) or len(rows) != len(questions): raise ScreeningError('provider_shape')
    result = []
    for question, row in zip(questions, rows):
        if not isinstance(row, dict) or row.get('name') != question['name']: raise ScreeningError('provider_shape')
        allowed = {item['value'] for item in question['choices']}
        chosen, confidence = row.get('choice'), row.get('confidence')
        usable = (row.get('type') == 'choice' and chosen in allowed and isinstance(confidence, (int, float))
                  and not isinstance(confidence, bool) and 0 <= confidence <= 1)
        result.append({'choice': chosen, 'confidence': float(confidence),
                       'probabilities': probabilities(row, allowed, chosen, float(confidence))} if usable else None)
    return result


def remember(c, judgment, policy, answers):
    """Store {input: (choice, confidence) or None} and drop other policies' rows."""
    now = time.time()
    c.executemany('INSERT OR REPLACE INTO decisions VALUES(?,?,?,?,?,?)',
                  [(judgment, policy, text, *(answer or (None, None)), now) for text, answer in answers.items()])
    c.execute('DELETE FROM decisions WHERE judgment=? AND policy!=?', (judgment, policy))


def read_pending(store, client, max_batches, pending, decide, judgment, policy, before_write):
    """Ask outside the transaction, then renew the lease and save that batch atomically."""
    decided = 0
    for _ in range(max_batches):
        inputs = pending()
        if not inputs: break
        answers = decide(client, inputs)
        with store.connect(True) as c:
            if before_write: before_write(c)
            remember(c, judgment, policy, answers)
        decided += len(inputs)
    return decided
