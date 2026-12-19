"""Source fields shared by browsing and screening, independent of board queries."""
import hashlib
import json
from urllib.parse import urlsplit


def safe_url(value):
    p = urlsplit(value or '')
    return p.scheme in {'https', 'http'} and bool(p.hostname) and not p.username and not p.password


def fingerprint(sources):
    # Ages, sync timestamps and source ordering must not requeue unchanged roles.
    fields = ['title','company','locations','description','degrees','sponsorship','h1b','apply_url','category']
    values = sorted({json.dumps({k:s.get(k) for k in fields}, sort_keys=True, ensure_ascii=False) for s in sources})
    return hashlib.sha256(json.dumps(values).encode()).hexdigest()
