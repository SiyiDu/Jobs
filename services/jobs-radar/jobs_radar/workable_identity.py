"""Verify public Workable short links against their employer's posting."""

import json
import re
from html.parser import HTMLParser
from urllib.parse import urlsplit

from .posting_keys import job_key


HOST = 'apply.workable.com'
ORIGIN = f'https://{HOST}'
SHORTCODE = r'[a-zA-Z0-9]{10}'
COMPANY = r'[a-z0-9](?:[a-z0-9-]*[a-z0-9])?'
SHORT_PATH = re.compile(rf'/j/({SHORTCODE})(?:/(?:apply|application))?/?')
POSTING_PATH = re.compile(rf'/({COMPANY})/j/({SHORTCODE})/?')


def _public_url(url):
    if (not isinstance(url, str) or len(url) > 4096
            or any(ord(c) <= 32 or ord(c) == 127 or c == '\\' for c in url)):
        return None
    try:
        page = urlsplit(url)
    except ValueError:
        return None
    if page.scheme == 'https' and page.netloc.lower() == HOST and not page.fragment:
        return page
    return None


def short_url(number):
    return f'{ORIGIN}/j/{number}'


def short_posting(url):
    """Read an observed short URL without sending any of its parameters."""
    page = _public_url(url)
    match = SHORT_PATH.fullmatch(page.path) if page else None
    return match[1] if match else None


def _scoped_posting(url):
    page = _public_url(url)
    if not page or page.query:
        return None
    match = POSTING_PATH.fullmatch(page.path)
    return match.groups() if match else None


def permanent_redirect(source, status, location):
    """Accept only a permanent redirect into the same public job shortcode."""
    if status not in {301, 308} or not isinstance(location, str) or not location:
        raise ValueError('posting_redirect_identity')
    number = short_posting(source)
    destination = ORIGIN + location if location.startswith('/') else location
    posting = _scoped_posting(destination)
    if not number or not posting or posting[1] != number:
        raise ValueError('posting_redirect_identity')
    return destination


class _CanonicalLink(HTMLParser):
    def __init__(self, body):
        super().__init__()
        self.links = []
        self.in_head = False
        self.feed(body)
        self.close()

    def handle_starttag(self, tag, attrs):
        if tag == 'head':
            self.in_head = True
        elif tag == 'body':
            self.in_head = False
        if tag != 'link' or not self.in_head:
            return
        rel = [value for name, value in attrs if name == 'rel']
        if any('canonical' in (value or '').lower().split() for value in rel):
            href = [value for name, value in attrs if name == 'href']
            self.links.append(href[0] if len(rel) == len(href) == 1 else None)

    def handle_endtag(self, tag):
        if tag == 'head':
            self.in_head = False


def evidence(body, number, destination):
    posting = _scoped_posting(destination)
    if not posting or posting[1] != number:
        raise ValueError('posting_identity_mismatch')
    links = _CanonicalLink(body.decode('utf-8')).links
    if len(links) != 1 or _scoped_posting(links[0]) != posting:
        raise ValueError('posting_identity_mismatch')
    company = posting[0]
    canonical = json.dumps([HOST, 'workable', '@official', company, number],
                           separators=(',', ':'))
    return canonical, {job_key(short_url(number)), job_key(destination)}


def official(key):
    return isinstance(key, str) and key.startswith('["apply.workable.com","workable","@official",')
