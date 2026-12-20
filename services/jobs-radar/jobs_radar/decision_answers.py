"""Single choices and plain checkboxes answered by the Decisions API.

A confident choice is an answer; anything less is left for the person, with the
leading choice as a hint. Text, multi-select and search fields stay with the
answer model."""
import json
import re
import time
import httpx
from .answer_result import result
from .answer_timing import add
from .answer_transport import AnswerProviderError

ENDPOINT = 'https://api.openai.com/v1/decisions'
VERSION = 'decisions-2'
THRESHOLD = 0.9
MAX_OPTIONS = 60
SINGLE = {'radio', 'yesno', 'custom-radio', 'select-one', 'combobox'}
CHECKBOX = {'checkbox', 'custom-checkbox'}
UNKNOWN = 'The applicant information does not determine this answer'
INSTRUCTIONS = (
    'You answer job-application questions for one applicant, as the applicant would answer them. '
    "Use the applicant's Profile facts first. Answering settings, standard declarations and filling preferences are the "
    "applicant's own decisions for their question classes: apply them directly. "
    "Within the applicable scope, use the applicant's person-origin answers and prefer newer information; other origins are context. "
    'Read every option fully, preserving negations, time windows and compound qualifications. '
    'Apply enabled declarations when acknowledging routine notices or procedures on the current form, even when phrased as already read or understood. '
    'Certifications about independent facts or completed activities require evidence. '
    'Personal facts, legal status, credentials, numbers and exact dates come from the applicant information. '
    "Choose unknown only when the applicant's answer truly cannot be determined.")


def eligible(field):
    if field['type'] in CHECKBOX: return not field['options']
    return field['type'] in SINGLE and 2 <= len(field['options']) <= MAX_OPTIONS


def question(field):
    text = (field.get('section','') + '\n' if field.get('section') else '') + field['question'] + ('\n' + field['description'] if field['description'] else '')
    if 'matchValue' in field:
        text += '\nMatch this already determined answer: ' + json.dumps(field['matchValue'], ensure_ascii=False)
    if not field['options']:
        return {'type': 'predicate', 'name': field['fieldId'], 'instructions': 'The applicant checks this box: ' + text}
    return {'type': 'choice', 'name': field['fieldId'], 'instructions': text,
            'choices': [{'value': f'c{index}', 'description': option['label']} for index, option in enumerate(field['options'])]
                       + [{'value': 'unknown', 'description': ('No single equivalent option' if 'matchValue' in field else UNKNOWN)}]}


MATCH_INSTRUCTIONS = (
    'Map each fixed answer to the single offered choice expressing it. Use the question only for context, units and polarity. '
    'Do not answer it again. Return unknown for no match, ambiguous choices, added conditions or a different claim.')


async def decide(client, model, fields, data):
    """Provider answers keyed by fieldId; failures carry bounded metadata only."""
    started = time.monotonic()
    details = {}
    try:
        matching = all('matchValue' in f for f in fields)
        response = await client.post(ENDPOINT, json={
            'model': model, 'questions': [question(field) for field in fields],
            'input': [{'role': 'developer', 'content': MATCH_INSTRUCTIONS if matching else INSTRUCTIONS},
                      {'role': 'user', 'content': json.dumps(data, ensure_ascii=False)}]})
        details['httpStatus'] = response.status_code
        request_id = response.headers.get('x-request-id', '')
        if re.fullmatch(r'[A-Za-z0-9_-]{1,160}', request_id):
            details['providerRequestId'] = request_id
        if response.status_code != 200:
            details['category'] = 'http_error'
            raise ValueError()
        body = response.json()
        rows = body.get('answers') if isinstance(body, dict) else None
        if not isinstance(rows, list):
            details['category'] = 'invalid_response'
            raise ValueError()
        return {row['name']: row for row in rows if isinstance(row, dict) and isinstance(row.get('name'), str)}
    except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError) as error:
        details.setdefault('category', 'timeout' if isinstance(error, httpx.TimeoutException) else
                           'transport_error' if isinstance(error, httpx.HTTPError) else 'invalid_response')
        details['elapsedMs'] = round((time.monotonic() - started) * 1000)
        raise AnswerProviderError(details) from None
    finally:
        add('decisionMs', time.monotonic() - started)


def _number(value):
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and 0 <= value <= 1 else None


def checked(raw, field, pid, version, threshold=THRESHOLD):
    raw = raw if isinstance(raw, dict) else {}
    answered = dict(questionZh='', answerZh='', reasonZh='', source='decision', jobSpecific=True)
    if not field['options']:
        probability = _number(raw.get('probability'))
        if probability is not None and (probability >= threshold or probability <= 1 - threshold):
            return result(field, pid, version, 'answer', probability >= threshold, **answered)
        if probability is None:
            return result(field, pid, version, reasonZh='AI 没有返回这道题的有效回答，请重试', interruptionReason='answer_missing')
        return result(field, pid, version, reasonZh='AI 没有把握是否勾选，请你决定')
    match = re.fullmatch(r'c(\d+)', str(raw.get('choice') or ''))
    confidence = _number(raw.get('confidence'))
    if confidence is None or not match and raw.get('choice') != 'unknown' or match and int(match[1]) >= len(field['options']):
        return result(field, pid, version, reasonZh='AI 没有返回这道题的有效回答，请重试', interruptionReason='answer_missing')
    if not match:
        return result(field, pid, version, reasonZh='资料里没有这道题需要的信息，请你选择')
    option = field['options'][int(match[1])]
    if confidence >= threshold:
        return result(field, pid, version, 'answer', option['value'], **answered)
    return result(field, pid, version, reasonZh=lean_reason(option['label'], confidence))


def leaning(raw, field, threshold=THRESHOLD):
    """(option, confidence) of an unsure choice shown to the person as a hint, or None."""
    raw = raw if isinstance(raw, dict) else {}
    match = re.fullmatch(r'c(\d+)', str(raw.get('choice') or ''))
    confidence = _number(raw.get('confidence'))
    if not field['options'] or not match or confidence is None or confidence >= threshold or int(match[1]) >= len(field['options']):
        return None
    return field['options'][int(match[1])], confidence


def lean_reason(label, confidence, zh=''):
    short = lambda text: text if len(text) <= 80 else text[:79] + '…'
    shown = f'{short(zh)}（{short(label)}）' if zh and zh != label else short(label)
    return f'AI 没有把握，倾向「{shown}」（{round(confidence * 100)}%），请你选择'
