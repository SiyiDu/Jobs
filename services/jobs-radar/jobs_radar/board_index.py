"""Persistent, rebuildable browsing fields. Application state stays in its ledger.

Source/title writes enqueue affected jobs through SQLite triggers. Store commits
rebuild those jobs in the same transaction, including writes from other processes.
Reads do no classification or source decoding. Future-dated sources are rebuilt
when they enter the discovery window; no TTL or response cache is involved.
"""
import ast
import json
import time
import hashlib
from pathlib import Path

from .geography import non_us_only, screening_locations
from .intern_companies import normalize_company
from .scope import STREAM_IDS
from .posting_fields import fingerprint, safe_url

# A stream's first snapshot is its existing backlog. Its roles posted within
# this window count as discovered then; older ones keep their posting time.
BACKLOG_RECENT_SECONDS = 7 * 86400


def index_version(directory):
    """Only derivation, schema and trigger changes invalidate materialized fields."""
    digest = hashlib.sha256()
    # Include helpers reachable from the schema or materializer. A presentation
    # helper in the same file should never invalidate every stored row.
    for name, roots in (
        ('board_index', {'initialize', 'refresh'}),
        ('posting_fields', {'fingerprint', 'safe_url'}),
        ('geography', {'non_us_only', 'screening_locations'}),
        ('intern_companies', {'normalize_company'}),
    ):
        module = ast.parse((directory / (name + '.py')).read_bytes())
        functions = {node.name: node for node in module.body if isinstance(node, ast.FunctionDef)}
        needed = roots.copy()
        # Keep imports, constants and any module-level effects conservatively.
        pending = [node for node in module.body if not isinstance(node, ast.FunctionDef)]
        pending.extend(functions[key] for key in roots)
        while pending:
            for ref in ast.walk(pending.pop()):
                if isinstance(ref, ast.Name) and ref.id in functions and ref.id not in needed:
                    pending.append(functions[ref.id])
                    needed.add(ref.id)
        for node in module.body:
            if isinstance(node, ast.FunctionDef) and node.name not in needed and not node.decorator_list:
                continue
            if isinstance(node, ast.FunctionDef) and ast.get_docstring(node):
                node.body = node.body[1:]
            digest.update(ast.dump(node, include_attributes=False).encode())
    countries = json.loads((directory / 'profile.schema.json').read_bytes())['x-uiOptions']['countries']
    digest.update(json.dumps([STREAM_IDS, countries], ensure_ascii=False).encode())
    return 'board-index-v2:' + digest.hexdigest()


VERSION = index_version(Path(__file__).parent)


def initialize(c):
    c.execute('''CREATE TABLE IF NOT EXISTS board_jobs(
        job_id TEXT, kind TEXT, active INTEGER, company_key TEXT, company_fold TEXT,
        title TEXT, text_search TEXT, location_search TEXT, foreign_only INTEGER,
        ca INTEGER, ca_remote INTEGER, focus_remote INTEGER, engineering INTEGER,
        data_engineering INTEGER, family TEXT, basis TEXT, fingerprint TEXT,
        added_at REAL, sort_at REAL, payload TEXT, PRIMARY KEY(job_id,kind))''')
    c.execute('CREATE INDEX IF NOT EXISTS board_jobs_added ON board_jobs(kind,active,added_at DESC,job_id)')
    c.execute('CREATE INDEX IF NOT EXISTS board_jobs_sorted ON board_jobs(kind,active,sort_at DESC,job_id)')
    c.execute('''CREATE TABLE IF NOT EXISTS board_source_companies(
        job_id TEXT, kind TEXT, company_key TEXT, PRIMARY KEY(job_id,kind,company_key))''')
    # Each role's distinct source titles, which the title family judgment reads.
    c.execute('''CREATE TABLE IF NOT EXISTS board_source_titles(
        job_id TEXT, kind TEXT, title TEXT, PRIMARY KEY(job_id,kind,title))''')
    c.execute('CREATE TABLE IF NOT EXISTS board_refresh(job_id TEXT PRIMARY KEY,due REAL NOT NULL)')
    c.execute('CREATE INDEX IF NOT EXISTS board_refresh_due ON board_refresh(due)')
    c.execute('CREATE TABLE IF NOT EXISTS board_index_version(version TEXT PRIMARY KEY)')
    # Recorded once, so pruning a stream's old rows never moves its first snapshot.
    c.execute('CREATE TABLE IF NOT EXISTS stream_starts(stream TEXT PRIMARY KEY,first_seen REAL NOT NULL)')
    current = c.execute('SELECT 1 FROM board_index_version WHERE version=?', (VERSION,)).fetchone()
    for table, key, columns in (
        ('observations', 'job_id', 'job_id,stream,source_id,payload,present,first_seen'),
        ('search_index', 'job_id', 'job_id,stream,source_id,kind,active,visible,posted_at'),
        ('job_title_overrides', 'job_id', 'job_id,title'),
        ('jobs', 'id', 'id,first_seen'),
    ):
        for event, references in (('INSERT', ['NEW']), ('UPDATE', ['OLD', 'NEW']), ('DELETE', ['OLD'])):
            if not current:
                c.execute(f'DROP TRIGGER IF EXISTS board_{table}_{event.lower()}')
            change = event + (' OF ' + columns if event == 'UPDATE' else '')
            guard = (' WHEN ' + ' OR '.join(f'OLD.{name} IS NOT NEW.{name}' for name in columns.split(','))) if event == 'UPDATE' else ''
            body = ''.join(f'INSERT INTO board_refresh VALUES({ref}.{key},0) ON CONFLICT(job_id) DO UPDATE SET due=0;' for ref in references)
            c.execute(f'CREATE TRIGGER IF NOT EXISTS board_{table}_{event.lower()} AFTER {change} ON {table}{guard} BEGIN {body} END')
    if not current:
        c.execute('DELETE FROM board_jobs')
        c.execute('DELETE FROM board_source_companies')
        c.execute('DELETE FROM board_source_titles')
        c.execute('INSERT INTO board_refresh SELECT id,0 FROM jobs WHERE true ON CONFLICT(job_id) DO UPDATE SET due=0')
        c.execute('DELETE FROM board_index_version')
        c.execute('INSERT INTO board_index_version VALUES(?)', (VERSION,))
    refresh(c)


def pending(c):
    return c.execute('SELECT 1 FROM board_refresh WHERE due<=? LIMIT 1', (time.time(),)).fetchone() is not None


def refresh(c):
    now = time.time()
    ids = [r[0] for r in c.execute('SELECT job_id FROM board_refresh WHERE due<=?', (now,))]
    if not ids:
        return
    starts = dict(c.execute('SELECT stream,first_seen FROM stream_starts').fetchall())
    for offset in range(0, len(ids), 250):
        batch = ids[offset:offset + 250]
        marks = ','.join('?' for _ in batch)
        jobs = {r['id']:dict(r) for r in c.execute(f'''SELECT j.id,j.first_seen,t.title AS override_title
            FROM jobs j LEFT JOIN job_title_overrides t ON t.job_id=j.id WHERE j.id IN ({marks})''', batch)}
        grouped = {jid:[] for jid in batch}
        for row in c.execute(f'''SELECT o.*,s.kind AS indexed_kind,s.active,s.visible,s.posted_at
                FROM observations o LEFT JOIN search_index s USING(stream,source_id)
                WHERE o.job_id IN ({marks}) ORDER BY o.stream,o.source_id''', batch):
            grouped[row['job_id']].append(dict(row))
            # First discovery is immutable. Only the first affected job of a
            # new stream needs the minimum across that stream's full snapshot.
            # A title edit must not read every observation under the write lock.
            stream = row['stream']
            if stream not in starts:
                starts[stream] = c.execute('SELECT MIN(first_seen) FROM observations WHERE stream=?',
                                          (stream,)).fetchone()[0]
                c.execute('INSERT INTO stream_starts VALUES(?,?)', (stream, starts[stream]))
        for jid, observations in grouped.items():
            c.execute('DELETE FROM board_jobs WHERE job_id=?', (jid,))
            c.execute('DELETE FROM board_source_companies WHERE job_id=?', (jid,))
            c.execute('DELETE FROM board_source_titles WHERE job_id=?', (jid,))
            c.execute('DELETE FROM board_refresh WHERE job_id=?', (jid,))
            future = []
            for item in observations:
                item['source'] = json.loads(item['payload'])
                if (item['stream'] in STREAM_IDS and item['present'] and item['active'] and item['visible']
                        and item['posted_at'] is not None and item['posted_at'] > now):
                    future.append(item['posted_at'])
            if future:
                c.execute('INSERT INTO board_refresh VALUES(?,?)', (jid,min(future)))
            job = jobs.get(jid)
            if not job:
                continue
            # The job survives source cleanup; re-discovery must not reset its age.
            added = min([job['first_seen'], *(o['first_seen'] for o in observations)])
            backlog = [o['posted_at'] for o in observations
                       if o['first_seen'] == added == starts.get(o['stream']) and o['posted_at'] is not None
                       and o['posted_at'] < added - BACKLOG_RECENT_SECONDS]
            if backlog:
                added = max(backlog)
            for kind in ('newgrad','internship'):
                history = [o for o in observations if o['source'].get('kind') == kind]
                active = [o for o in observations if o['indexed_kind'] == kind and o['stream'] in STREAM_IDS
                          and o['present'] and o['active'] and o['visible']
                          and (o['posted_at'] is None or o['posted_at'] <= now)]
                sources = [o['source'] for o in active or history]
                if not sources:
                    continue
                sources.sort(key=lambda s:({'simplify':0,'speedyapply':1,'vanshb03':2}.get(s['source'],9),s.get('source_id','')))
                primary = sources[0]
                company = primary['company']
                title = job['override_title'] or primary['title']
                locations = list(dict.fromkeys(loc for s in sources for loc in s.get('locations',[])))
                urls = list(dict.fromkeys(s['apply_url'] for s in sources if safe_url(s.get('apply_url'))))
                token = fingerprint(sources)
                posted = max((s.get('posted_at') or 0 for s in sources),default=0) or None
                payload = dict(id=jid,kind=kind,company=company,title=title,locations=locations,
                    categories=list(dict.fromkeys(s.get('category','') for s in sources)),
                    sources=list(dict.fromkeys(s['source'] for s in sources)),
                    apply_url=urls[0] if urls else None,
                    source_url=next((s.get('source_url') for s in sources if safe_url(s.get('source_url'))),None),
                    posted_at=posted,first_seen=job['first_seen'],added_at=added,
                    active=bool(active),fingerprint=token)
                c.execute('INSERT INTO board_jobs VALUES('+','.join('?' for _ in range(20))+')', (
                    jid,kind,bool(active),normalize_company(company),company.casefold(),title,
                    (company+' '+title).casefold(),' '.join(locations).casefold(),
                    non_us_only(screening_locations(sources)),
                    # ca, ca_remote and focus_remote are retired. Their columns
                    # stay so an older image can roll back onto this database.
                    0,0,0,
                    0,0,  # engineering and data_engineering, likewise retired
                    # family and basis are retired: the board query reads judged source titles.
                    'unknown','unknown',token,added,added,json.dumps(payload,ensure_ascii=False)))
                c.executemany('INSERT INTO board_source_companies VALUES(?,?,?)',
                    [(jid,kind,name) for name in {normalize_company(s.get('company','')) for s in sources}])
                c.executemany('INSERT INTO board_source_titles VALUES(?,?,?)',
                    [(jid,kind,name) for name in {s.get('title') or '' for s in sources}])
