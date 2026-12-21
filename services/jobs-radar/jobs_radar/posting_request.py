"""Shared public posting request identity for fetching and screening."""
import re
from urllib.parse import quote, unquote, urlsplit, urlunsplit

from .posting_keys import workday_endpoint

SLUG = re.compile(r'[A-Za-z0-9][A-Za-z0-9._ -]{0,127}')
UUID = re.compile(r'[0-9a-fA-F-]{36}')
CODE = re.compile(r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}')
ORACLE = re.compile(r'/hcmUI/CandidateExperience/[A-Za-z_-]{2,8}/sites/([A-Za-z0-9_-]{1,64})/job/([A-Za-z0-9_-]{1,64})(?:/.*)?')
HOST = re.compile(r'(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]')

def posting_request(url):
    """Map a feed URL to (reader, request URL, posting key). Known ATS postings
    use their public APIs or pages; any other public HTTPS page is read for its
    JobPosting markup."""
    try:
        p = urlsplit(url or '')
        if p.scheme != 'https' or p.username or p.password or p.port not in (None, 443) or len(url) > 4096:
            return None
    except (TypeError, ValueError):
        return None
    host = (p.hostname or '').lower()
    if not HOST.fullmatch(host): return None
    parts = [unquote(x) for x in p.path.split('/') if x]
    if host.endswith('.greenhouse.io') and 'jobs' in parts:
        i = parts.index('jobs')
        if 0 < i < len(parts) - 1 and SLUG.fullmatch(parts[i-1]) and parts[i+1].isdigit():
            return 'greenhouse', f'https://boards-api.greenhouse.io/v1/boards/{quote(parts[i-1])}/jobs/{parts[i+1]}?content=true', None
    elif host == 'jobs.lever.co' and len(parts) >= 2 and SLUG.fullmatch(parts[0]) and UUID.fullmatch(parts[1]):
        return 'lever', f'https://api.lever.co/v0/postings/{quote(parts[0])}/{parts[1]}', None
    elif host == 'jobs.ashbyhq.com' and len(parts) >= 2 and SLUG.fullmatch(parts[0]) and UUID.fullmatch(parts[1]):
        return 'ashby', f'https://api.ashbyhq.com/posting-api/job-board/{quote(parts[0])}', parts[1].lower()
    elif host == 'jobs.smartrecruiters.com' and len(parts) >= 2 and SLUG.fullmatch(parts[0]):
        posting = parts[1].split('-')[0]
        if posting.isdigit():
            return 'smartrecruiters', f'https://api.smartrecruiters.com/v1/companies/{quote(parts[0])}/postings/{posting}', None
    elif host.endswith('.myworkdayjobs.com'):
        target = workday_endpoint(url)
        if target: return 'workday', target['cxs_url'], None
    elif host.endswith('.oraclecloud.com') and (match := ORACLE.fullmatch(p.path)):
        site, job = match.groups()
        return 'oracle', (f'https://{host}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all'
                          f'&onlyData=true&finder=ById;Id=%22{job}%22,siteNumber={site}'), None
    elif host == 'apply.workable.com' and len(parts) >= 3 and parts[1] == 'j' and CODE.fullmatch(parts[0]) and CODE.fullmatch(parts[2]):
        return 'workable', f'https://apply.workable.com/api/v2/accounts/{parts[0]}/jobs/{parts[2]}', None
    elif host == 'apply.careers.microsoft.com' and parts[:2] == ['careers', 'job'] and len(parts) >= 3 and parts[2].isdigit():
        return 'eightfold', f'https://{host}/api/apply/v2/jobs/{parts[2]}?domain=microsoft.com', None
    elif host.endswith('.icims.com') and len(parts) >= 2 and parts[0] == 'jobs' and parts[1].isdigit():
        # The posting page framed for embedding carries the JobPosting markup.
        return 'icims', f'https://{host}/jobs/{parts[1]}/job?in_iframe=1', None
    elif host in {'www.amazon.jobs', 'amazon.jobs'} and 'jobs' in parts:
        i = parts.index('jobs')
        if i < len(parts) - 1 and parts[i+1].isdigit():
            return 'amazon', f'https://www.amazon.jobs/en/jobs/{parts[i+1]}', None
    elif host in {'lifeattiktok.com', 'joinbytedance.com'} and len(parts) >= 2 and parts[0] == 'search' and parts[1].isdigit():
        return 'tiktok', f'https://{host}/search/{parts[1]}', None
    elif host.endswith('.bamboohr.com') and len(parts) >= 2 and parts[0] == 'careers' and parts[1].isdigit():
        return 'bamboohr', f'https://{host}/careers/{parts[1]}/detail', None
    elif host == 'jobs.apple.com' and 'details' in parts:
        i = parts.index('details')
        if i < len(parts) - 1 and re.fullmatch(r'[0-9]+(?:-[0-9]+)?', parts[i+1]):
            return 'apple', f'https://jobs.apple.com/en-us/details/{parts[i+1]}', None
    page = urlunsplit(('https', host, p.path or '/', p.query, ''))
    if host.endswith('.ultipro.com') and parts[-1:] == ['OpportunityDetail']: return 'ultipro', page, None
    return 'page', page, None


def same_posting(left, right):
    """Compare the complete reader request, including any per-job response key."""
    if left == right: return True
    request = posting_request(left)
    return request is not None and request == posting_request(right)


def register_posting_match(c):
    c.create_function('same_posting', 2, same_posting, deterministic=True)
