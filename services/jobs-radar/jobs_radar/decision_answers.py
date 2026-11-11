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
# The interface's own limit, for clients that commit the chosen candidate as it is.
ENTRY_MAX_OPTIONS = 255
SINGLE = {'radio', 'yesno', 'custom-radio', 'select-one', 'combobox'}
CHECKBOX = {'checkbox', 'custom-checkbox'}
UNKNOWN = 'The applicant information does not determine this answer'
INSTRUCTIONS = (
    'You answer job-application questions for one applicant, as the applicant would answer them. '
    "Use the applicant's Profile facts first. Answering settings, standard declarations and filling preferences are the "
    "applicant's own decisions for their question classes: apply them directly. "
    "Past answers apply within their stated scope and applicability; person-origin answers are the applicant's own, other origins are context. "
    'Newer information wins. Read every option fully, preserving negations, time windows and compound qualifications. '
    'Personal facts, legal status, credentials, numbers and exact dates come from the applicant information. '
    "Choose unknown only when the applicant's answer truly cannot be determined.")


def within(field, limit):
    if field['type'] in CHECKBOX: return not field['options']
    return field['type'] in SINGLE and 2 <= len(field['options']) <= limit


def eligible(field):
    return within(field, MAX_OPTIONS)


def question(field, context=''):
    text = field['question'] + ('\n' + field['description'] if field['description'] else '') + ('\n' + context if context else '')
    if not field['options']:
        return {'type': 'predicate', 'name': field['fieldId'], 'instructions': 'The applicant checks this box: ' + text}
    return {'type': 'choice', 'name': field['fieldId'], 'instructions': text,
            'choices': [{'value': f'c{index}', 'description': option['label']} for index, option in enumerate(field['options'])]
                       + [{'value': 'unknown', 'description': UNKNOWN}]}


async def decide(client, model, fields, data, context=None):
    """Provider answers keyed by fieldId; failures carry bounded metadata only."""
    started = time.monotonic()
    details = {}
    try:
        response = await client.post(ENDPOINT, json={
            'model': model, 'questions': [question(field, context(field) if context else '') for field in fields],
            'input': [{'role': 'developer', 'content': INSTRUCTIONS},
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


def checked(raw, field, pid, version, threshold=THRESHOLD, reasons=False):
    """With reasons, an unanswered field says which it is: the Profile lacks the
    fact, or the facts are there and the choice is still uncertain."""
    raw = raw if isinstance(raw, dict) else {}
    answered = dict(questionZh='', answerZh='', reasonZh='', source='decision', jobSpecific=True)
    unsure = {'interruptionReason': 'answer_unsure'} if reasons else {}
    lacking = {'interruptionReason': 'missing_fact'} if reasons else {}
    if not field['options']:
        probability = _number(raw.get('probability'))
        if probability is not None and (probability >= threshold or probability <= 1 - threshold):
            return result(field, pid, version, 'answer', probability >= threshold, **answered)
        if probability is None:
            return result(field, pid, version, reasonZh='AI 没有返回这道题的有效回答，请重试', interruptionReason='answer_missing')
        return result(field, pid, version, reasonZh='AI 没有把握是否勾选，请你决定', **unsure)
    match = re.fullmatch(r'c(\d+)', str(raw.get('choice') or ''))
    confidence = _number(raw.get('confidence'))
    if confidence is None or not match and raw.get('choice') != 'unknown' or match and int(match[1]) >= len(field['options']):
        return result(field, pid, version, reasonZh='AI 没有返回这道题的有效回答，请重试', interruptionReason='answer_missing')
    if not match:
        if confidence >= threshold:
            return result(field, pid, version, reasonZh='资料里没有这道题需要的信息，请你选择', **lacking)
        return result(field, pid, version, reasonZh='AI 没有把握资料能否回答这道题，请你选择', **unsure) if reasons else \
            result(field, pid, version, reasonZh='资料里没有这道题需要的信息，请你选择')
    option = field['options'][int(match[1])]
    if confidence >= threshold:
        return result(field, pid, version, 'answer', option['value'], **answered)
    label = option['label'] if len(option['label']) <= 80 else option['label'][:79] + '…'
    return result(field, pid, version, reasonZh=f'AI 没有把握，倾向「{label}」（{round(confidence * 100)}%），请你选择', **unsure)
