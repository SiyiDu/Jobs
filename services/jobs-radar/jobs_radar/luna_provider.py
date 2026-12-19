"""Shared model configuration, structured provider responses and safe error summaries."""
import json
import os
from pathlib import Path

import httpx

MODEL = 'gpt-6-luna'
LUNA_EFFORT = 'high'


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result: raise ScreeningError('job_coverage')
        result[key] = value
    return result


class ScreeningError(ValueError):
    """Only code-owned, bounded metadata may cross the scheduler log boundary."""
    def __init__(self, code, *, http_status=None, provider_code=None):
        super().__init__(code)
        self.code = code
        self.http_status = http_status
        self.provider_code = provider_code
        self.stage = 'provider'


ERROR_CODES = frozenset({
    'provider_http', 'provider_transport', 'provider_json', 'provider_incomplete',
    'provider_shape', 'job_coverage', 'decision_invalid', 'evidence_mismatch',
    'credential_missing', 'batch_limit', 'lock_lost', 'unexpected',
})
STAGES = frozenset({'credentials', 'progress', 'queue', 'provider', 'review', 'complete', 'lock', 'companies'})
PROVIDER_CODES = frozenset({
    'insufficient_quota', 'rate_limit_exceeded', 'invalid_api_key', 'model_not_found',
    'unsupported_value', 'unsupported_parameter', 'invalid_json_schema', 'invalid_request_error',
    'permission_denied', 'server_error', 'max_output_tokens', 'content_filter',
})


def failure_summary(exc):
    # Never serialize exception text, headers, request/response bodies or arbitrary attributes.
    result = {'screening': 'failed', 'error_type': 'ValueError' if isinstance(exc, ValueError) else 'Exception',
              'error_code': 'unexpected', 'stage': 'unknown'}
    if isinstance(exc, ScreeningError):
        if isinstance(exc.code,str) and exc.code in ERROR_CODES: result['error_code'] = exc.code
        if isinstance(exc.stage,str) and exc.stage in STAGES: result['stage'] = exc.stage
        if type(exc.http_status) is int and 100 <= exc.http_status <= 599:
            result['http_status'] = exc.http_status
        if isinstance(exc.provider_code,str) and exc.provider_code in PROVIDER_CODES:
            result['provider_code'] = exc.provider_code
    return result


def provider_json(client, endpoint, payload):
    try:
        response = client.post(endpoint, json=payload)
    except httpx.RequestError as exc:
        raise ScreeningError('provider_transport') from exc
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
        return response.json()
    except ValueError as exc:
        raise ScreeningError('provider_json') from exc


def request_output(client, instructions, inputs, schema):
    data = provider_json(client, 'https://api.openai.com/v1/responses', {
        'model':MODEL,'store':False,
        'instructions':instructions,
        'input':json.dumps(inputs,ensure_ascii=False),
        'reasoning':{'effort':LUNA_EFFORT},'max_output_tokens':8192,
        'text':{'format':{'type':'json_schema','name':'job_screening','strict':True,'schema':schema}},
    })
    if not isinstance(data, dict): raise ScreeningError('provider_shape')
    if data.get('status') != 'completed':
        details = data.get('incomplete_details')
        reason = details.get('reason') if isinstance(details, dict) else None
        raise ScreeningError('provider_incomplete', provider_code=reason if isinstance(reason,str) and reason in PROVIDER_CODES else None)
    try:
        content = ''.join(part.get('text','') for output in data.get('output',[]) for part in output.get('content',[])
                          if part.get('type') == 'output_text')
        decoded = json.loads(content, object_pairs_hook=unique_object)
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        if isinstance(exc, ScreeningError): raise
        raise ScreeningError('provider_shape') from exc
    return decoded, data.get('usage',{})


def api_key():
    key=os.environ.get('OPENAI_API_KEY','')
    if not key and os.environ.get('OPENAI_API_KEY_FILE'):
        key=Path(os.environ['OPENAI_API_KEY_FILE']).read_text(encoding='utf-8').strip()
    if not key:
        raise ScreeningError('credential_missing')
    return key
