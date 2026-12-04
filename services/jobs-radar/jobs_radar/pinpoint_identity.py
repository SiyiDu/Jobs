"""Pinpoint's hosted posting identifies the same posting on its custom domain."""
import json
import re
from urllib.parse import urlsplit

from .job_match import job_key

UUID = r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
LOCALE = r'[a-z]{2}(?:-[A-Za-z]{2})?'
TENANT = re.compile(r'(?!app\.|api\.|www\.)[a-z0-9][a-z0-9-]*\.pinpointhq\.com')
DOMAIN = re.compile(r'(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}')


def route(page):
    if TENANT.fullmatch(page.hostname or ''):
        return re.fullmatch(rf'/(?:{LOCALE}/)?postings/({UUID})/?', page.path)
    return None


def official(key):
    parts = json.loads(key)
    return (len(parts) == 3 and parts[1] == 'pinpoint'
            and TENANT.fullmatch(parts[0]) is not None
            and re.fullmatch(UUID, parts[2]) is not None)


def evidence(page, request):
    number = request['number']
    hosted = urlsplit(request['url']).hostname
    canonical = page.head_links.get('canonical', [])
    feeds = page.head_links.get('rss', [])
    if canonical != [f'https://{hosted}/postings/{number}'] or len(feeds) != 1:
        raise ValueError('pinpoint_posting_identity_missing')
    jobs = [item for item in map(json.loads, page.structured)
            if isinstance(item, dict) and item.get('@type') == 'JobPosting']
    if len(jobs) != 1 or not jobs[0].get('title') or jobs[0].get('identifier') != {
            '@type': 'PropertyValue', 'name': 'Pinpoint Job Posting ID', 'value': number}:
        raise ValueError('pinpoint_posting_identity_mismatch')
    feed = urlsplit(feeds[0])
    brand = feed.hostname or ''
    locale = re.fullmatch(rf'/({LOCALE})/jobs\.rss', feed.path)
    if (feed.scheme != 'https' or feed.netloc != brand or not DOMAIN.fullmatch(brand)
            or feed.query or feed.fragment or not locale):
        raise ValueError('pinpoint_custom_domain_missing')
    key = request['raw_key']
    if brand == hosted:
        return key, (key,)
    if brand == 'pinpointhq.com' or brand.endswith('.pinpointhq.com'):
        raise ValueError('pinpoint_custom_domain_mismatch')
    # The tenant explicitly publishes the custom host in its public head. Never
    # fetch a feed-supplied host or derive one from an untrusted listing.
    aliases = tuple(job_key(f'https://{brand}{prefix}/postings/{number}{query}')
                    for prefix in ('', '/' + locale[1])
                    for query in ('', '?ats=pinpointhq'))
    if any(not alias or json.loads(alias)[1] != 'exact' for alias in aliases):
        raise ValueError('pinpoint_custom_domain_mismatch')
    return key, (key, *aliases)
