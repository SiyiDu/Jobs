"""Public Dover identity and a separate, conservative fence for unmatched attempts."""
import json
import re
from urllib.parse import urlsplit

from .posting_keys import job_key


HOST = 'jobs.dover.com'
LEGACY = 'app.dover.io'
APP = 'app.dover.com'
ENDPOINT = 'https://app.dover.com/api/v1/inbound/application-portal-job/'
UUID = r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
LABEL = r'[a-z0-9](?:[a-z0-9-]*[a-z0-9])?'
BRAND = rf'{LABEL}(?:\.{LABEL})*'


def encoded(*parts):
    return json.dumps(parts, separators=(',', ':'))


def neutral(number):
    return encoded(HOST, 'path', f'/job/{number}')


def route(url):
    """Accept only public application routes, never a redirect parameter."""
    try:
        page = urlsplit(url or '')
        if page.scheme != 'https' or page.netloc.lower() not in {HOST, LEGACY, APP} or page.fragment:
            return None
        raw = job_key(url)
        if page.hostname == LEGACY:
            match = re.fullmatch(rf'/apply/job/({UUID})/?', page.path)
            if match and raw == encoded(LEGACY, 'exact', f'/apply/job/{match[1]}', '', ''):
                return raw, match[1]
        else:
            prefix = '/apply' if page.hostname == APP else ''
            match = re.fullmatch(rf'{prefix}/({BRAND})/({UUID})/?', page.path)
            if match and raw == encoded(page.hostname, 'path', f'{prefix}/{match[1]}/{match[2]}'):
                return raw, match[2]
    except (TypeError, ValueError, AttributeError):
        pass
    return None


def evidence(body, number):
    job = json.loads(body)
    if (not isinstance(job, dict) or job.get('id') != number
            or job.get('is_private') is not False or type(job.get('active')) is not bool
            or not isinstance(job.get('client_id'), str) or not re.fullmatch(UUID, job['client_id'])
            or any(not isinstance(job.get(field), str) or not job[field].strip()
                   for field in ('client_name', 'title'))):
        raise ValueError('posting_identity_mismatch')
    keys = {neutral(number), encoded(LEGACY, 'exact', f'/apply/job/{number}', '', '')}
    # Only the employer domain published by Dover names the branded route.
    # A feed label or a requested URL path is never employer evidence.
    domain = job.get('client_domain')
    if isinstance(domain, str) and re.fullmatch(BRAND, domain.lower().removeprefix('www.')):
        domain = domain.lower().removeprefix('www.')
        brands = {domain}
        labels = domain.split('.')
        if len(labels) == 2:
            brands.add(labels[0])
        keys.update(encoded(HOST, 'path', f'/{brand}/{number}') for brand in brands)
        keys.update(encoded(APP, 'path', f'/apply/{brand}/{number}') for brand in brands)
    return encoded(HOST, 'dover', '@official', job['client_id'], number), keys


def official(key):
    return isinstance(key, str) and key.startswith('["jobs.dover.com","dover","@official",')


def number_from_key(raw):
    try:
        parts = json.loads(raw)
        suffix = parts[4] if official(raw) and len(parts) == 5 else parts[2].rsplit('/', 1)[-1]
        if re.fullmatch(UUID, suffix):
            if official(raw) or (
                parts[0] in {HOST, LEGACY, APP} and route('https://' + parts[0] + parts[2]) == (raw, suffix)
            ):
                return suffix
    except (TypeError, ValueError, IndexError, KeyError, AttributeError):
        pass
    return None


_KEY_FILTER = '''(job_key LIKE '["jobs.dover.com",%' OR job_key LIKE '["app.dover.io","exact","/apply/job/%'
                 OR job_key LIKE '["app.dover.com","path","/apply/%')'''


def attempted(c):
    found = {}
    for jid, key in c.execute(f'''SELECT job_id,job_key FROM applications WHERE {_KEY_FILTER}
        AND (attempted_at IS NOT NULL OR confirmed_at IS NOT NULL OR status IN ('submitted','submitted_unconfirmed'))'''):
        if number := number_from_key(key):
            found.setdefault(number, set()).add(jid)
    for url, in c.execute('''SELECT json_extract(payload,'$.job_url') FROM application_events
        WHERE kind='extension' AND state='held' AND json_extract(result,'$.reason')='dover_identity_conflict' '''):
        if posting := route(url):
            found.setdefault(posting[1], set()).add(None)
    return found


def disputed(c, number):
    return c.execute("SELECT 1 FROM public_posting_checks WHERE url=? AND result='identity_conflict'",
                     (ENDPOINT + number,)).fetchone() is not None


def invalid_brand(c, raw, number):
    # A successful public check admits the neutral routes and only the named
    # brand. An unrecognized brand cannot inherit this verified identity.
    keys = {row[0] for row in c.execute('SELECT raw_key FROM official_posting_aliases WHERE raw_key IN (?,?)',
                                        (raw, neutral(number)))}
    return neutral(number) in keys and raw not in keys


def held_jobs(c):
    """Exclude ambiguous applications without changing any records."""
    attempts = attempted(c)
    verified = {raw for raw, in c.execute('''SELECT raw_key FROM official_posting_aliases
        WHERE canonical_key LIKE '["jobs.dover.com","dover","@official",%' ''')}
    conflicts = {url.removeprefix(ENDPOINT) for url, in c.execute(
        "SELECT url FROM public_posting_checks WHERE result='identity_conflict' AND url LIKE ?", (ENDPOINT + '%',))}
    if not attempts and not verified and not conflicts:
        return []
    held = set()
    for jid, key in c.execute(f'SELECT id,job_key FROM jobs WHERE {_KEY_FILTER}'):
        if not (number := number_from_key(key)):
            continue
        if (number in conflicts or attempts.get(number, set()) - {jid}
                or neutral(number) in verified and key not in verified and not official(key)):
            held.add(jid)
    return sorted(held)


def submission_hold():
    # The browser's final-submit fence reads the submission projection. Do not
    # give this possible match an application ID or an attributed timestamp.
    return dict(id=None, version=None, status='submitted_unconfirmed', attempted_at=None,
                confirmed_at=None, error=None, submitted=True, confirmed=False,
                label='同编号的 Dover 申请已有提交记录，归属待核对')
