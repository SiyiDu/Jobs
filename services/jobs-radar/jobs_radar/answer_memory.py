"""Saved facts retain provenance and scope; exact reuse and model context are separate."""
import hashlib
import json
import re
import unicodedata
from datetime import datetime, timezone
from .job_match import job_key
from .saved_responses import normalize_record


def normalized(value):
    return ' '.join(unicodedata.normalize('NFKC', value).casefold().split())


def company_key(value):
    """The same conservative ATS tenant boundary used by JobsJobMatch."""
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
    country = captured.get('country', '')
    current = context['country']
    if country == 'MIXED' or current == 'MIXED':
        return False
    if country and current and normalized(country) != normalized(current):
        return False
    # Unknown jurisdiction cannot expand a scoped answer onto another job whose
    # country differs in precision. Explicit global records retain global scope.
    if not same_job and country != current and (country or scope != 'global'):
        return False
    try:
        stamp = datetime.fromisoformat(captured.get('capturedAt', '').replace('Z', '+00:00'))
        if stamp.tzinfo is None or stamp.timestamp() > datetime.now(timezone.utc).timestamp() + 300:
            return False
    except (TypeError, ValueError):
        return False
    return True


def context_records(rows, key, context):
    """One provenance-preserving input format for both answer engines."""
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
        try:
            newer = (row.get('origin') == 'person' and
                     datetime.fromisoformat(row.get('context', {}).get('capturedAt', '').replace('Z', '+00:00')) >
                     datetime.fromisoformat(context.get('profileVersion', '').replace('Z', '+00:00')))
        except (ValueError, TypeError):
            newer = False
        result.append({'savedResponse': ident, 'question': question, 'response': row['response'],
                       'origin': row.get('origin', 'legacy'), 'scope': row.get('scope', 'job'),
                       'context': row.get('context', {}), 'applicable': applies(row, context),
                       'newerThanProfile': newer})
    return result


def applicable_content(records):
    """What each applicable answer says, independent of order and of where or
    when it was last confirmed: re-confirming an unchanged answer on another
    job rewrites its context and moves it to the end. Both engines retire an
    in-flight batch only when this changes."""
    return sorted(json.dumps([normalized(r['question']), r['response'], r['scope'], r['origin'], r['newerThanProfile']],
                             ensure_ascii=False) for r in records if r['applicable'])


class AnswerMemory:
    def __init__(self, store, profile_id, fields, context):
        self.store, self.key = store, 'jobsResponses:' + profile_id
        self.fields, self.context = fields, context
        self.revision, rows = self.read()
        self.records = self.context_records(rows)
        self.references = {r["savedResponse"]: r for r in self.records if r["applicable"]}
        self.by_field = self.select(rows)

    def context_records(self, rows):
        return context_records(rows, self.key, self.context)

    def select(self, rows):
        records = self.context_records(rows)
        return {field['fieldId']: {row['savedResponse']: row for row in records
                if row['origin'] == 'person' and row['applicable']
                and normalized(row['question']) == normalized(field['question'])}
                for field in self.fields}

    def read(self):
        with self.store.connect() as c:
            if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='management_documents'").fetchone():
                return 0, []
            row = c.execute('SELECT value,revision FROM management_documents WHERE key=?', (self.key,)).fetchone()
        return (row['revision'], json.loads(row['value'])) if row else (0, [])

    def current(self):
        revision, rows = self.read()
        # Every tab saves into one document. Only answers that apply to this
        # job (job, company or global scope) can change this batch; saves for
        # other jobs or companies must not retire it.
        return revision == self.revision or applicable_content(self.context_records(rows)) == applicable_content(self.records)

    def prompt(self):
        return self.records
