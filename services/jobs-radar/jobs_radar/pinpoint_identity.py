"""Pinpoint's hosted posting identifies the same posting on its custom domain."""
import json
import re
from urllib.parse import urlsplit

from .posting_keys import job_key

UUID = r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
LOCALE = r'[a-z]{2}(?:-[A-Za-z]{2})?'
TENANT = re.compile(r'(?!app\.|api\.|www\.)[a-z0-9][a-z0-9-]*\.pinpointhq\.com')
DOMAIN = re.compile(r'(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}')
POSTING = re.compile(rf'/(?:(?P<locale>{LOCALE})/)?postings/(?P<number>{UUID})/?')


def route(page):
    if TENANT.fullmatch(page.hostname or ''):
        return POSTING.fullmatch(page.path)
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
    if not clean_https(feed) or not locale:
        raise ValueError('pinpoint_custom_domain_missing')
    if brand == hosted:
        return request['raw_key'], (request['raw_key'],)
    return aliases(request, brand, locale[1])


def clean_https(url):
    return (url.scheme == 'https' and url.netloc == url.hostname
            and not url.query and not url.fragment)


def redirect(request, status, location):
    destination = urlsplit(location or '')
    path = POSTING.fullmatch(destination.path)
    if (status not in {301, 308} or not clean_https(destination) or not path
            or path['number'] != request['number']):
        raise ValueError('pinpoint_redirect_identity_mismatch')
    return aliases(request, destination.hostname or '', path['locale'])


def aliases(request, brand, locale):
    if not DOMAIN.fullmatch(brand) or brand.endswith(('.local', '.localhost', '.test', '.invalid', '.example')):
        raise ValueError('pinpoint_custom_domain_mismatch')
    if brand == 'pinpointhq.com' or brand.endswith('.pinpointhq.com'):
        raise ValueError('pinpoint_custom_domain_mismatch')
    # Only the official tenant declares this origin. It is never fetched by the
    # verifier or taken from an untrusted listing parameter.
    prefixes = ('', '/' + locale) if locale else ('',)
    keys = tuple(job_key(f"https://{brand}{prefix}/postings/{request['number']}{query}")
                 for prefix in prefixes for query in ('', '?ats=pinpointhq'))
    if any(not key or json.loads(key)[1] != 'exact' for key in keys):
        raise ValueError('pinpoint_custom_domain_mismatch')
    key = request['raw_key']
    return key, (key, *keys)
