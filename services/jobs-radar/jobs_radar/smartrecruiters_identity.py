"""Public posting IDs and publication UUIDs from the official Posting API."""
import hashlib
import json
import re
import time
from urllib.parse import quote

import httpx


def initialize(c):
    c.executescript('''CREATE TABLE IF NOT EXISTS official_posting_aliases(
        raw_key TEXT PRIMARY KEY, canonical_key TEXT NOT NULL, endpoint TEXT NOT NULL,
        response_sha256 TEXT NOT NULL, checked_at REAL NOT NULL);
        CREATE INDEX IF NOT EXISTS official_posting_aliases_canonical ON official_posting_aliases(canonical_key);''')


def target(url):
    from .posting_keys import job_key
    key = job_key(url)
    parts = json.loads(key) if key else []
    if len(parts) != 4 or parts[:2] != ['jobs.smartrecruiters.com', 'smartrecruiters']:
        return None
    company, posting = parts[2:]
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,150}', company):
        return None
    return key, company, posting, f'https://api.smartrecruiters.com/v1/companies/{quote(company)}/postings/{quote(posting)}'


def ensure(store, url, client=None):
    request = target(url)
    if not request:
        return
    raw_key, company, posting, endpoint = request
    with store.connect(read_only=True) as c:
        old = c.execute('SELECT checked_at FROM official_posting_aliases WHERE raw_key=?', (raw_key,)).fetchone()
    if old and old[0] > time.time() - 7 * 86400:
        return
    def fetch(active):
        with active.stream('GET', endpoint, follow_redirects=False, timeout=5, headers={'Accept': 'application/json'}) as response:
            if response.status_code != 200:
                return
            body = bytearray()
            for chunk in response.iter_bytes():
                body.extend(chunk)
                if len(body) > 1024 * 1024:
                    return
        data = json.loads(body)
        numeric, uuid = data.get('id'), data.get('uuid')
        if (not isinstance(numeric, str) or not re.fullmatch(r'\d{6,}', numeric)
                or not isinstance(uuid, str) or not re.fullmatch(r'[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}', uuid)
                or posting not in (numeric, uuid) or data.get('company', {}).get('identifier', '').casefold() != company.casefold()):
            return
        keys = [json.dumps(['jobs.smartrecruiters.com', 'smartrecruiters', company, identity], separators=(',', ':')) for identity in (numeric, uuid)]
        with store.connect(True) as c:
            for key in keys:
                old = c.execute('SELECT canonical_key FROM official_posting_aliases WHERE raw_key=?', (key,)).fetchone()
                if old and old[0] != keys[0]:
                    return  # Changed identities never silently move old applications.
            for key in keys:
                c.execute('''INSERT INTO official_posting_aliases VALUES(?,?,?,?,?)
                    ON CONFLICT(raw_key) DO UPDATE SET checked_at=excluded.checked_at,response_sha256=excluded.response_sha256''',
                    (key, keys[0], endpoint, hashlib.sha256(body).hexdigest(), time.time()))
    try:
        if client is not None:
            fetch(client)
        else:
            with httpx.Client() as active:
                fetch(active)
    except (httpx.HTTPError, ValueError, TypeError, AttributeError):
        return  # Offline lookup preserves the current binding; a hint is not proof.
