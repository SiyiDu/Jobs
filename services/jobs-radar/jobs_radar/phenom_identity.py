"""Resolve public Phenom career pages backed by an already verified Workday posting."""
import json
import re
from urllib.parse import parse_qsl

from . import workday_identity
from .greenhouse_identity import https_page
from .job_match import job_key, TRACKING


BOARD = re.compile(r'(?:careers|jobs)\.([a-z0-9][a-z0-9-]{0,62})\.com')
ROUTE = re.compile(r'/(?:global|[a-z]{2})/[a-z]{2}/job/([A-Za-z0-9_-]{4,128})(?:/[\w-]+)?/?')


def requisitions(c):
    """One set per tenant for the entire source inventory."""
    result = {}
    for key, in c.execute('SELECT DISTINCT canonical_key FROM workday_postings'):
        parts = json.loads(key)
        if len(parts) == 5 and parts[1:3] == ['workday', '@official']:
            result.setdefault(parts[3], set()).add(parts[4])
    return result


def route(url):
    if not isinstance(url, str) or not url.startswith(('https://careers.', 'https://jobs.')):
        return None
    page = https_page(url)
    if (page and (domain := BOARD.fullmatch(page.hostname or '')) and (path := ROUTE.fullmatch(page.path))
            and all(TRACKING.fullmatch(k) for k, _ in parse_qsl(page.query, keep_blank_values=True))):
        return domain[1], path[1], page._replace(query='').geturl()


def candidate(url, raw, verified):
    if not (board := route(url)):
        return None
    tenant, number, endpoint = board
    # A branded URL may carry the board's full sequence instead of the
    # requisition. This only schedules a read of that same public page.
    if tenant in verified and (number in verified[tenant] or re.fullmatch(r'[A-Z0-9_-]+EXTERNAL[A-Z]{4,8}', number)):
        return dict(kind='phenom', raw_key=raw, tenant=tenant, number=number, url=endpoint)


def localize(url, status, location):
    # A region selector proves nothing. Retain the full posting path,
    # changing only the region on the same origin. Never fetch a landing page.
    page = https_page(url)
    if (status != 303 or not (path := re.fullmatch(r'/global/([a-z]{2})(/job/.+)', page.path))
            or not re.fullmatch(r'/[a-z]{2}/' + path[1], location or '')):
        raise ValueError('phenom_locale_mismatch')
    return page._replace(path=location + path[2]).geturl()


def evidence(page, data, request, url):
    job = data.get('jobDetail', {}).get('data', {}).get('job', {})
    req = job.get('reqId')
    posting = [j for j in map(json.loads, page.structured)
               if isinstance(j, dict) and j.get('@type') == 'JobPosting']
    links = page.head_links.get('canonical', [])
    if (job.get('ats') != 'WORKDAY' or job.get('siteType') != 'external'
            or not isinstance(req, str) or not req or job.get('jobRequisitionId') != req
            or job.get('jobId') != req or request['number'] not in (req, job.get('jobSeqNo'))
            or request['number'] != req and not request['number'].startswith(f"{job.get('refNum')}{req}EXTERNAL")
            or len(posting) != 1 or posting[0].get('identifier', {}).get('value') != req
            or len(links) != 1 or not (detail := https_page(links[0])) or detail.query
            or not ROUTE.fullmatch(detail.path)
            or url.rstrip('/') not in {detail.geturl().rstrip('/'), detail.geturl().rstrip('/').rsplit('/', 1)[0]}):
        raise ValueError('phenom_identity_mismatch')
    link = https_page(job.get('applyUrl'))
    if (not link or link.query or not link.hostname.endswith('.myworkdayjobs.com')
            or not re.fullmatch(r'/(?:[a-z]{2}-[A-Z]{2}/)?[A-Za-z0-9_-]+/job/[^/]+/[^/]+/apply/?', link.path)
            or not (target := workday_identity.endpoint(link.geturl()))
            or target['tenant'] != request['tenant']):
        raise ValueError('phenom_apply_mismatch')
    # The caller checks this exact pair in workday_postings in the write
    # transaction. A matching number or sequence alone cannot bind a board.
    keys = {request['raw_key'], job_key(url), job_key(detail.geturl())}
    return workday_identity.official_key(target, req), target['raw_key'], keys
