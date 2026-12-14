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
    for url, seen in c.execute("""SELECT json_extract(payload,'$.apply_url'),first_seen FROM observations
                                WHERE json_extract(payload,'$.apply_url') IS NOT NULL"""):
        if url:
            result[url] = min(seen, result.get(url, seen))
    return result


def posting_urls(c):
    """One inventory for discovery and application-first matching.

    Only public ATS targets can be constructed from a receipt. An untrusted
    link in a record must never turn into a new arbitrary network request.
    """
    import json
    from urllib.parse import urlsplit
    from . import greenhouse_identity as gh, dover_identity as dover, posting_candidates
    from .job_match import job_key
    result = observed_urls(c)
    for raw, url, seen in c.execute("""SELECT job_key,json_extract(record,'$.jobLink'),updated
            FROM applications WHERE record IS NOT NULL AND coalesce(deleted,0)=0"""):
        # A record can be keyed by the ATS while its public link has already
        # changed to a branded site, or vice versa.
        linked = job_key(url)
        for key in {raw, linked} - {None}:
            try:
                parts = json.loads(key)
            except ValueError:
                continue
            if not isinstance(parts, list) or len(parts) < 3 or not all(isinstance(p, str) for p in parts):
                continue
            if scoped := gh.scoped(parts):
                result.setdefault(scoped, seen)
            elif site := posting_candidates.jobvite(parts):
                result.setdefault('https://jobs.jobvite.com' + site[0], seen)
            elif len(parts) == 3 and parts[1] == 'icims' and parts[0].endswith('.icims.com') and parts[2].isdecimal():
                result.setdefault(f'https://{parts[0]}/jobs/{parts[2]}/job', seen)
            elif len(parts) == 3 and parts[1] in ('gh_jid', 'greenhouse_custom') and parts[2].isdecimal():
                public = url if key == linked and gh.https_page(url) else f'https://{parts[0]}/?gh_jid={parts[2]}'
                result.setdefault(public, seen)
        if not linked:
            continue
        host = urlsplit(url).hostname
        if (dover.route(url) or gh.unscoped(url) or posting_candidates.variant(json.loads(linked))
                or host == 'jobs.apple.com' or host.endswith(('.myworkdayjobs.com', '.myworkdaysite.com'))):
            result.setdefault(url, seen)
    return result


async def refresh_postings(store, client, **options):
    import asyncio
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
