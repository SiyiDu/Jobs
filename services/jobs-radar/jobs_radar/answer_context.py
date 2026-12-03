"""Saved-answer scope and provenance shared by every answer engine."""
import hashlib
import json
import re
import unicodedata
from datetime import datetime, timezone
from .job_match import job_key
from .saved_responses import normalize_record


def question_qualifiers(row):
    return tuple(normalized(row.get(key) or '') for key in ('description', 'section'))


def normalized(value):
    return ' '.join(unicodedata.normalize('NFKC', value).casefold().split())


def company_key(value):
    """The same conservative ATS tenant boundary used by JobsJobMatch."""
    if not value: return None
    try:
        parts = json.loads(value)
        if not isinstance(parts, list) or len(parts) < 3 or any(not isinstance(p, str) or not p for p in parts):
            return None
        host, kind, identity = parts[:3]
        tenant = None
        if len(parts) == 4 and ((kind == 'greenhouse' and re.search(r'(^|\.)greenhouse\.io$', host))
                or (kind == 'smartrecruiters' and host == 'jobs.smartrecruiters.com')
                or (kind == 'adp' and re.search(r'(^|\.)adp\.com$', host))):
            tenant = identity
        elif kind == 'path' and re.fullmatch(r'jobs\.(?:eu\.)?lever\.co|jobs\.ashbyhq\.com|apply\.workable\.com|ats\.rippling\.com', host):
            match = re.match(r'^/([^/]+)/[^/]+', identity)
            tenant = match[1] if match else None
        elif kind == 'workday' and re.fullmatch(r'[^.]+\.wd\d+\.(?:myworkdayjobs|myworkdaysite)\.com', host):
            tenant = host
        elif kind in {'icims','eightfold','taleo','oracle','avature','pinpoint','path'} and re.fullmatch(
                r'[^.]+\.(?:icims\.com|eightfold\.ai|taleo\.net|avature\.net|pinpointhq\.com|bamboohr\.com|breezy\.hr|applytojob\.com|theresumator\.com|freshteam\.com)', host
                ) and not re.match(r'^(?:www|jobs|careers|apply|app|ats)\.', host):
            tenant = host
        elif kind == 'avature' and host == 'careers.mantech.com':
            tenant = host
        elif kind == 'oracle' and re.fullmatch(r'[^.]+\.fa\.[^.]+\.oraclecloud\.com', host):
            tenant = host
        elif kind in {'microsoft','amd','tesla','tiktok','amazon','google','bytedance','apple','meta','greenhouse_custom'}:
            tenant = host
        return json.dumps([host, 'company', tenant], separators=(',', ':'), ensure_ascii=False) if tenant else None
    except (TypeError, ValueError):
        return None


def request_context(payload):
    url, country = payload.get('jobUrl', ''), payload.get('jobCountry', '')
    if not isinstance(url, str) or len(url) > 3000 or not isinstance(country, str) or len(country) > 100:
        raise ValueError('Invalid answer job context')
    key = job_key(url) if url else None
    return {'jobKey': key or '', 'companyKey': company_key(key) or '', 'country': country}


def applies(record, context):
    captured = record.get('context', {})
    top, latest = record.get('jobKey'), captured.get('jobKey')
    # Confirming a company answer on another job of that company used to move
    # only its captured job. Within one company the latest confirmation holds.
    if top and latest and top != latest and (
            record.get('scope') != 'company' or not company_key(top) or company_key(top) != company_key(latest)):
        return False
    key = latest or top or ''
    company = company_key(key)
    if captured.get('companyKey') and captured['companyKey'] != company:
        return False
    same_job = bool(key and key == context['jobKey'])
    scope = record.get('scope', 'job')
    if scope not in {'job', 'company', 'global'}:
        return False
    if scope == 'job' and not same_job:
        return False
    if scope == 'company' and (not company or company != context['companyKey']):
        return False
    # One country rule for every scope: an answer confirmed under a country
    # applies where the asking form names the same country or names none, and
    # one confirmed where none was named applies under any. Precedence (job,
    # then company, then global) therefore holds wherever the form names no
    # country: a company's exception is never skipped there while the global
    # answer it overrides applies.
    country = captured.get('country', '')
    current = context['country']
    if country == 'MIXED' or current == 'MIXED':
        return False
    if country and current and normalized(country) != normalized(current):
        return False
    return captured_time(record) is not None


def moment(value):
    if not value: return None
    try:
        stamp = datetime.fromisoformat(value.replace('Z', '+00:00'))
        return stamp.timestamp() if stamp.tzinfo else None
    except (ValueError, TypeError, AttributeError):
        return None


def captured_time(record):
    """When the answer was last confirmed; never a time in the future."""
    captured = record.get('context') if isinstance(record.get('context'), dict) else {}
    stamp = moment(captured.get('capturedAt'))
    return stamp if stamp is not None and stamp <= datetime.now(timezone.utc).timestamp() + 300 else None


def reuse_status(row, answer_since):
    """Why a saved answer would not fill a field directly, whatever job asks.
    The answer service checks the same record against the asking job with applies()."""
    try:
        record = normalize_record({**row, 'key': row.get('key') or row.get('question')})
    except (ValueError, TypeError, AttributeError):
        record = None
    if not record or not isinstance(record.get('question'), str) or not record['question'].strip():
        return {'direct': False, 'reasons': ['invalid_record']}
    reasons = []
    if record.get('origin') != 'person':
        reasons.append('not_person')
    captured = captured_time(record)
    if captured is None:
        reasons.append('missing_context')
    elif (since := moment(answer_since)) is None or captured <= since:
        reasons.append('profile_changed')
    context = record.get('context', {})
    top, latest = record.get('jobKey'), context.get('jobKey')
    scope = record.get('scope', 'job')
    key = latest or top or ''
    if scope == 'job':
        reasons.append('job_only')
    elif scope == 'company' and not company_key(key):
        reasons.append('no_company')
    if (top and latest and top != latest and (scope != 'company' or not company_key(top) or company_key(top) != company_key(latest))
            or context.get('companyKey') and context['companyKey'] != company_key(key) or context.get('country') == 'MIXED'):
        reasons.append('context_mismatch')
    # Where a directly reusable answer still is not reused (applies() and the
    # exact match): a country it was confirmed under, a choice's option list.
    limits, country = [], context.get('country')
    if scope != 'job' and isinstance(country, str) and country.strip() and country != 'MIXED':
        limits.append('country_bound')
    if isinstance(record.get('options'), list) and record['options']:
        limits.append('options_bound')
    return {'direct': not reasons, 'reasons': reasons, 'limits': limits,
            **({'country': country.strip()[:100]} if 'country_bound' in limits else {})}


def context_records(rows, key, context, since=None):
    """One provenance-preserving input format for both answer engines. `since` is
    when the Profile's answer content last changed."""
    result = []
    for raw in rows:
        try:
            if not isinstance(raw, dict):
                continue
            row = normalize_record({**raw, 'key': raw.get('key') or raw.get('question')})
        except ValueError:
            continue
        question = row.get('question') or row.get('key')
        if not isinstance(question, str) or not question.strip():
            continue
        ident = hashlib.sha256(json.dumps([key, row], sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:24]
        captured, began = captured_time(row), moment(since)
        newer = row.get('origin') == 'person' and captured is not None and began is not None and captured > began
        result.append({'savedResponse': ident, 'question': question, 'response': row['response'],
                       **{k:row[k] for k in ('description','section') if row.get(k)},
                       'origin': row.get('origin', 'legacy'), 'scope': row.get('scope', 'job'),
                       'context': row.get('context', {}), 'applicable': applies(row, context),
                       'newerThanProfile': newer})
    return result


def applicable_content(records):
    """What each applicable answer says, independent of order and of where or
    when it was last confirmed: re-confirming an unchanged answer on another
    job rewrites its context and moves it to the end. An in-flight batch is
    interrupted only when this changes."""
    return sorted(json.dumps([normalized(r['question']), question_qualifiers(r), r['response'], r['scope'], r['origin'], r['newerThanProfile']],
                             ensure_ascii=False) for r in records if r['applicable'])
