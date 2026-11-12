"""Conservative URL identity. Titles never authorize an automatic merge."""
import hashlib


def identity(url: str) -> str:
    from .job_match import job_key
    key=job_key(url)
    if not key: raise ValueError('Expected an identifiable public application URL')
    return key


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
