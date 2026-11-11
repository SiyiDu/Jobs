"""Closed-choice judgments by the Decisions API, remembered by their exact input.

A judgment is asked once for each input under one policy: its wording and the
model. The stored answer keeps the model's confidence, so each reader applies
its own threshold and can change it without asking again. A question the model
refuses or answers outside its choices is stored without a choice, so it is not
asked again under the same policy.
"""
import time

import httpx

from .decision_answers import ENDPOINT
from .luna_screening import MODEL, PROVIDER_CODES, ScreeningError

MAX_QUESTIONS = 400


def choice(name, instructions, choices):
    return {'type': 'choice', 'name': name, 'instructions': instructions,
            'choices': [{'value': value, 'description': description} for value, description in choices.items()]}


def request(guidance, subject, questions):
    if not 1 <= len(questions) <= MAX_QUESTIONS: raise ScreeningError('batch_limit')
    return {'model': MODEL, 'questions': questions,
            'input': [{'role': 'developer', 'content': guidance}, {'role': 'user', 'content': subject}]}


def answers(response, questions):
    """Answers in question order as (choice, confidence), or None for a
    question without a usable answer. Provider failures raise ScreeningError."""
    # Never log a response body, request headers, or arbitrary provider exceptions.
    if response.status_code != 200:
        provider_code = None
        try:
            error = response.json().get('error', {})
            candidate = error.get('code') if isinstance(error, dict) else None
            if isinstance(candidate, str) and candidate in PROVIDER_CODES: provider_code = candidate
        except (ValueError, AttributeError): pass
        raise ScreeningError('provider_http', http_status=response.status_code, provider_code=provider_code)
    try:
        body = response.json()
    except ValueError as exc:
        raise ScreeningError('provider_json') from exc
    rows = body.get('answers') if isinstance(body, dict) else None
    if not isinstance(rows, list) or len(rows) != len(questions): raise ScreeningError('provider_shape')
    result = []
    for question, row in zip(questions, rows):
        if not isinstance(row, dict) or row.get('name') != question['name']: raise ScreeningError('provider_shape')
        allowed = {item['value'] for item in question['choices']}
        chosen, confidence = row.get('choice'), row.get('confidence')
        usable = (row.get('type') == 'choice' and chosen in allowed and isinstance(confidence, (int, float))
                  and not isinstance(confidence, bool) and 0 <= confidence <= 1)
        result.append((chosen, float(confidence)) if usable else None)
    return result


def ask(client, guidance, subject, questions):
    body = request(guidance, subject, questions)
    try:
        response = client.post(ENDPOINT, json=body)
    except httpx.RequestError as exc:
        raise ScreeningError('provider_transport') from exc
    return answers(response, questions)


async def ask_async(client, guidance, subject, questions):
    """The same judgment for callers on an event loop."""
    body = request(guidance, subject, questions)
    try:
        response = await client.post(ENDPOINT, json=body)
    except httpx.RequestError as exc:
        raise ScreeningError('provider_transport') from exc
    return answers(response, questions)


def remember(c, judgment, policy, answers):
    """Store {input: (choice, confidence) or None} and drop other policies' rows."""
    now = time.time()
    c.executemany('INSERT OR REPLACE INTO decisions VALUES(?,?,?,?,?,?)',
                  [(judgment, policy, text, *(answer or (None, None)), now) for text, answer in answers.items()])
    c.execute('DELETE FROM decisions WHERE judgment=? AND policy!=?', (judgment, policy))
