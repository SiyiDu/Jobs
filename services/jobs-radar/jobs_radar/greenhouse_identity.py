"""Resolve public and embedded postings through Greenhouse's own tenant data."""

import hashlib
import json
import re
from urllib.parse import parse_qs, urljoin, urlsplit

from .job_match import TRACKING, job_key


HOST = 'job-boards.greenhouse.io'
LEGACY = 'boards.greenhouse.io'
BOARDS = {HOST, 'job-boards.eu.greenhouse.io', 'job-boards.anz.greenhouse.io'}
EMBED = '/embed/job_app'
NUMBER = r'[1-9][0-9]{0,19}'
TENANT = r'[a-z0-9][a-z0-9_-]{0,149}'
HOSTNAME = r'(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}'


def https_page(url):
    try:
        if not isinstance(url, str) or len(url) > 4096 or any(ord(ch) <= 32 or ord(ch) == 127 for ch in url):
            return None
        page = urlsplit(url)
        if page.scheme == 'https' and not page.fragment and page.netloc == page.hostname:
            return page
    except ValueError:
        pass
    return None


def embed(url):
    page = https_page(url)
    if not page or page.hostname not in BOARDS | {LEGACY} or page.path not in {EMBED, EMBED + '/'}:
        return None
    params = {k: v for k, v in parse_qs(page.query, keep_blank_values=True).items() if not TRACKING.fullmatch(k)}
    number = params.get('token', [''])
    tenant = params.get('for', [])
    if (set(params) - {'token', 'for'} or len(number) != 1 or not re.fullmatch(NUMBER, number[0])
            or 'for' in params and (len(tenant) != 1 or not re.fullmatch(TENANT, tenant[0]))):
        return None
    return (tenant[0] if tenant else ''), number[0]


def unscoped(url):
    parsed = embed(url)
    return parsed[1] if parsed and not parsed[0] and urlsplit(url).hostname in {HOST, LEGACY} else None


def scoped(parts):
    if (len(parts) == 4 and parts[0] in BOARDS and parts[1] == 'greenhouse'
            and re.fullmatch(TENANT, parts[2]) and re.fullmatch(NUMBER, parts[3])):
        return f'https://{parts[0]}{EMBED}?for={parts[2]}&token={parts[3]}'


def legacy_url(number):
    # The legacy host, unlike the current host, redirects a token-only request
    # to the provider-selected tenant for this exact posting.
    return f'https://{LEGACY}{EMBED}?token={number}'


def scoped_redirect(location, status, number):
    parsed = embed(location)
    if (status not in {301, 308} or not parsed or not parsed[0]
            or parsed[1] != number or urlsplit(location).hostname != HOST):
        raise ValueError('posting_redirect_identity')
    return f'https://{HOST}{EMBED}?for={parsed[0]}&token={number}'


def official(key):
    return isinstance(key, str) and key.startswith(OFFICIAL_PREFIXES)


OFFICIAL_PREFIXES = tuple(f'["{host}","greenhouse","@official",' for host in BOARDS)


def evidence(document, url, number, *, legacy=True, observed=()):
    tenant, token = embed(url)
    host = urlsplit(url).hostname
    if not tenant or token != number or host not in BOARDS or legacy and host != HOST:
        raise ValueError('posting_identity_missing')
    try:
        loaders = document['state']['loaderData']
        board = loaders['root']
        page = loaders['routes/embed.job_app']
        posting = page['jobPost']
    except (KeyError, TypeError) as error:
        raise ValueError('posting_identity_missing') from error
    if (board.get('urlToken') != tenant or page.get('urlToken') != tenant
            or board.get('embedded') is not True or board.get('isJobPost') is not True
            or board.get('preview') or str(page.get('jobPostId')) != number
            or not isinstance(posting.get('title'), str) or not posting['title'].strip()):
        raise ValueError('posting_identity_mismatch')
    canonical = json.dumps([host, 'greenhouse', '@official', tenant, number], separators=(',', ':'))
    routes = [url, f'https://{host}/{tenant}/jobs/{number}']
    # Only a permanent provider redirect proves ownership of a tenantless
    # token. A directly checked scoped page never claims that token.
    if legacy:
        routes.append(legacy_url(number))
    keys = {key for route in routes if (key := job_key(route))}
    # The board itself and its job must declare the same employer host.
    # A job redirect alone is tenant-configurable and cannot bind another site.
    public_url = posting.get('public_url')
    employer = https_page(public_url)
    homepage = https_page((board.get('boardConfiguration') or {}).get('job_board_public_url'))
    numbers = parse_qs(employer.query, keep_blank_values=True).get('gh_jid', []) if employer else []
    # A few boards repeat their parameter. Require the exact observed URL
    # in the provider's own data and reject even one conflicting value.
    exact_repeat = not legacy and public_url in observed and len(numbers) > 1 and set(numbers) == {number}
    if (homepage and employer and employer.hostname == homepage.hostname
            and re.fullmatch(HOSTNAME, employer.hostname)
            and not employer.hostname.endswith('.greenhouse.io')
            and (numbers == [number] or exact_repeat)):
        raw = job_key(public_url)
        if raw and json.loads(raw)[1] in {'gh_jid', 'greenhouse_custom'}:
            keys.add(raw)
    return canonical, keys


def detail_source(url):
    """A public board entry that can redirect to a descriptive detail path.

    Only request the original board directory and posting number, and only
    after the provider has independently confirmed this employer and job.
    """
    page = https_page(url)
    if (not page or not re.fullmatch(HOSTNAME, page.hostname or '')
            or not re.fullmatch(r'/(?:[a-z]{2}(?:-[a-z]{2})?/)?(?:careers/)?(?:jobs|positions|openings)/?', page.path, re.I)):
        return None
    query = parse_qs(page.query, keep_blank_values=True)
    values = query.pop('gh_jid', [])
    if (len(values) != 1 or not re.fullmatch(NUMBER, values[0])
            or any(not TRACKING.fullmatch(k) for k in query)):
        return None
    short = page._replace(query='gh_jid=' + values[0]).geturl()
    raw = job_key(short)
    if raw and json.loads(raw)[1] == 'gh_jid':
        return dict(kind='greenhouse_detail', url=short, raw_key=raw, number=values[0])


def detail_redirect(request, status, location):
    source = urlsplit(request['url'])
    dest = https_page(urljoin(request['url'], location or ''))
    path = source.path.rstrip('/') + '/' + request['number']
    if (status not in {301, 302, 307, 308} or not dest or dest.netloc != source.netloc
            or not re.fullmatch(re.escape(path) + r'(?:/[a-zA-Z0-9_-]+)?/?', dest.path)
            or any(not TRACKING.fullmatch(k) for k in parse_qs(dest.query, keep_blank_values=True))):
        raise ValueError('posting_redirect_identity')
    clean = dest._replace(query='').geturl()
    detail = job_key(clean)
    if not detail or json.loads(detail)[1] != 'exact':
        raise ValueError('posting_redirect_identity')
    proof = json.dumps([status, request['url'], clean]).encode()
    return dict(raw_keys={detail}, canonical_key=request['canonical_key'], endpoint=request['url'],
                response_sha256=hashlib.sha256(proof).hexdigest())
