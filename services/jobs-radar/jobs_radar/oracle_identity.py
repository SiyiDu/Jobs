"""Oracle Careers jobsearch URLs that share Oracle's own recruiting tenant."""
import json
import re


CAREERS = 'careers.oracle.com'
TENANT = 'eeho.fa.us2.oraclecloud.com'
RAW_PREFIX = '["careers.oracle.com","exact",'
POSTING = re.compile(r'^/?[a-z]{2}(?:[-_][a-z]{2})?/sites/jobsearch/job/([0-9]+)(?:/apply(?:/[a-z0-9_-]+)*)?/?$', re.I)


def canonical(key):
    if not key or not key.startswith(RAW_PREFIX):
        return None
    _, _, path, _, fragment = json.loads(key)
    # /jobs/#en/... is the previous frontend. The current site uses the path.
    route = fragment if path == '/jobs' else path if not fragment else ''
    match = POSTING.fullmatch(route)
    if match:
        return json.dumps([TENANT, 'oracle', match[1]], separators=(',', ':'))
    return None
