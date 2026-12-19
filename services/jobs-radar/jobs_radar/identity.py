"""Conservative URL identity. Titles never authorize an automatic merge."""
import hashlib

from .posting_keys import job_key


def identity(url: str) -> str:
    key=job_key(url)
    if not key: raise ValueError('Expected an identifiable public application URL')
    return key


def source_identity(observation) -> str:
    """A source row's job identity. A public link to a company's job board names
    no posting, so that row is identified by its source and never merged by URL."""
    from urllib.parse import urlsplit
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


async def refresh_postings(store, client, **options):
    import asyncio
    from .posting_candidates import posting_urls
    from .workday_identity import refresh as workday
    from .public_posting_identity import refresh as public
    with store.connect(read_only=True) as c:
        known = posting_urls(c)
    # A throttled CXS tenant must not stall unrelated provider checks.
    ready = {}
    cxs, postings = await asyncio.gather(
        workday(store, client, known, ready_boards=ready, **options),
        public(store, client, known, **options))
    # An employer board may have become verifiable during this very run.
    # Revisit only the affected pages within the original public read cap.
    spare = options.get('limit', 200) - postings['checked']
    if ready and spare > 0 and options.get('urls') is None:
        extra = await public(store, client, ready, limit=spare)
        for field, count in extra.items():
            postings[field] = postings.get(field, 0) + count
    return {'workday': cxs, 'public': postings}
