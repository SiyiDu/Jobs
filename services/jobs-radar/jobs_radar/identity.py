"""Conservative URL identity. Titles never authorize an automatic merge."""
import hashlib


def identity(url: str) -> str:
    from .job_match import job_key
    key=job_key(url)
    if not key: raise ValueError('Expected an identifiable public application URL')
    return key


def source_identity(observation) -> str:
    """A source row's job identity. A public link to a company's job board names
    no posting, so that row is identified by its source and never merged by URL."""
    from urllib.parse import urlsplit
    from .job_match import job_key
    url = observation.get('apply_url')
    if url:
        if key := job_key(url):
            return key
        parsed = urlsplit(url)
        if parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password:
            raise ValueError('Expected an identifiable public application URL')
    return f"{observation['source']}:{observation['source_id']}"


def stable_id(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()[:24]


def observed_urls(c):
    """Project URLs before grouping; SQLite GROUP BY spills whole feed payloads.

    Legacy observations contain long descriptions. Sorting those JSON values
    exhausts the collector's bounded /tmp even though the URL set is small.
    """
    result = {}
    for url, seen in c.execute("SELECT json_extract(payload,'$.apply_url'),first_seen FROM observations"):
        if url:
            result[url] = min(seen, result.get(url, seen))
    return result
