"""Resolve legacy Greenhouse embeds through the provider's own tenant data."""

import json
import re
from urllib.parse import parse_qs, urlsplit

from .job_match import TRACKING, job_key


HOST = 'job-boards.greenhouse.io'
LEGACY = 'boards.greenhouse.io'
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
    if not page or page.hostname not in {HOST, LEGACY} or page.path not in {EMBED, EMBED + '/'}:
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
    return parsed[1] if parsed and not parsed[0] else None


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
    return isinstance(key, str) and key.startswith('["job-boards.greenhouse.io","greenhouse","@official",')


def evidence(document, url, number):
    tenant, _ = embed(url)
    if not tenant:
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
    canonical = json.dumps([HOST, 'greenhouse', '@official', tenant, number], separators=(',', ':'))
    routes = (legacy_url(number), url, f'https://{HOST}/{tenant}/jobs/{number}')
    keys = {key for route in routes if (key := job_key(route))}
    # The board itself and its job must declare the same employer host.
    # A job redirect alone is tenant-configurable and cannot bind another site.
    public_url = posting.get('public_url')
    employer = https_page(public_url)
    homepage = https_page((board.get('boardConfiguration') or {}).get('job_board_public_url'))
    if (homepage and employer and employer.hostname == homepage.hostname
            and re.fullmatch(HOSTNAME, employer.hostname)
            and not employer.hostname.endswith('.greenhouse.io')
            and parse_qs(employer.query, keep_blank_values=True).get('gh_jid') == [number]):
        raw = job_key(public_url)
        if raw and json.loads(raw)[1] in {'gh_jid', 'greenhouse_custom'}:
            keys.add(raw)
    return canonical, keys
