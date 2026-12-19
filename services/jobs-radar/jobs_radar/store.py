import hashlib
import json
import logging
import shutil
import sqlite3
import sys
import time
from contextlib import contextmanager
from pathlib import Path

from .sources import source_health
from .identity import source_identity, stable_id
from .scope import STREAM_IDS, discovery_scope

STATES = {"not_started", "in_progress", "needs_input", "submitted_unconfirmed", "submitted", "retryable_failure", "skipped"}

logger = logging.getLogger(__name__)
# The database allows one writer. A writer that keeps the others waiting this
# long, or waits this long itself, is named in the log.
SLOW_WRITE_SECONDS = 2.0


def _report_slow_write(opened, began, write, changed):
    now = time.monotonic()
    if began is not None:
        waited, held = began - opened, now - began
    elif write:
        waited, held = now - opened, 0.0
    else:
        waited, held = 0.0, now - opened if changed else 0.0
    if max(waited, held) < SLOW_WRITE_SECONDS:
        return
    try:
        caller = sys._getframe(3)
        place = f'{Path(caller.f_code.co_filename).name}:{caller.f_lineno} {caller.f_code.co_name}'
    except ValueError:
        place = 'unknown'
    logger.warning('slow_write waited=%.1fs held=%.1fs at %s', waited, held, place)


def encoded(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


class Store:
    def __init__(self, path):
        self._board_ready = False
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._initialize_schema()

    def _initialize_schema(self):
        """Core startup order; versioned domain migrations retain their validators.

        Feature-specific tables stay with their modules. Populated legacy
        application data still requires the explicit archived migration release.
        """
        with self.connect() as c:
            new_database = not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' LIMIT 1").fetchone()
            c.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,identity TEXT UNIQUE,first_seen REAL,last_seen REAL);
            CREATE TABLE IF NOT EXISTS job_aliases(alias_id TEXT PRIMARY KEY,canonical_id TEXT NOT NULL,created REAL);
            CREATE TABLE IF NOT EXISTS observations(stream TEXT,source_id TEXT,job_id TEXT,payload TEXT,
                first_seen REAL,last_seen REAL,present INTEGER DEFAULT 1,PRIMARY KEY(stream,source_id));
            CREATE INDEX IF NOT EXISTS observations_job ON observations(job_id);
            CREATE INDEX IF NOT EXISTS observations_posting_url
                ON observations(json_extract(payload,'$.apply_url'),first_seen)
                WHERE json_extract(payload,'$.apply_url') IS NOT NULL;
            CREATE TABLE IF NOT EXISTS search_index(stream TEXT,source_id TEXT,job_id TEXT,source TEXT,kind TEXT,
                category TEXT,title_company TEXT,locations TEXT,h1b TEXT,active INTEGER,visible INTEGER,posted_at REAL,
                PRIMARY KEY(stream,source_id));
            CREATE INDEX IF NOT EXISTS search_posted ON search_index(active,visible,posted_at);
            CREATE INDEX IF NOT EXISTS search_job ON search_index(job_id);
            CREATE INDEX IF NOT EXISTS search_active_jobs ON search_index(active,visible,job_id);
            CREATE TABLE IF NOT EXISTS snapshots(stream TEXT,source_id TEXT,hash TEXT,observed_at REAL,payload TEXT,
                PRIMARY KEY(stream,source_id,hash));
            CREATE TABLE IF NOT EXISTS source_health(stream TEXT PRIMARY KEY,last_attempt REAL,last_success REAL,
                count INTEGER,error TEXT,run_id TEXT);
            CREATE TABLE IF NOT EXISTS applications(job_id TEXT PRIMARY KEY,status TEXT,version INTEGER DEFAULT 0,
                updated REAL,detail TEXT DEFAULT '',evidence TEXT DEFAULT '[]',owner_run_id TEXT);
            CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,job_id TEXT,event TEXT,actor TEXT,created REAL,payload TEXT);
            CREATE INDEX IF NOT EXISTS audit_screening_job ON audit(job_id,id DESC) WHERE event='screening';
            CREATE TABLE IF NOT EXISTS idempotency(key TEXT PRIMARY KEY,hash TEXT,result TEXT);
            CREATE TABLE IF NOT EXISTS recruiting_sync(mailbox TEXT PRIMARY KEY,last_success REAL,summary TEXT);
            CREATE TABLE IF NOT EXISTS owner_submission_undo(job_id TEXT PRIMARY KEY,version INTEGER,expires REAL,application TEXT,reviews TEXT);
            CREATE TABLE IF NOT EXISTS locks(name TEXT PRIMARY KEY,owner TEXT,expires REAL);
            CREATE TABLE IF NOT EXISTS job_role_family(job_id TEXT,kind TEXT,family TEXT,fingerprint TEXT,
                evidence TEXT,updated REAL,PRIMARY KEY(job_id,kind));
            CREATE TABLE IF NOT EXISTS job_screening(job_id TEXT,kind TEXT,state TEXT,reason TEXT,detail TEXT,
                evidence TEXT,fingerprint TEXT,reviewed_at REAL,expires_at REAL,version INTEGER DEFAULT 1,
                manual_keep INTEGER DEFAULT 0,PRIMARY KEY(job_id,kind));
            CREATE TABLE IF NOT EXISTS company_preferences(company_key TEXT PRIMARY KEY,name TEXT NOT NULL,
                keep INTEGER NOT NULL CHECK(keep IN (0,1)),actor TEXT NOT NULL,policy TEXT NOT NULL,
                reviewed_at REAL NOT NULL,version INTEGER NOT NULL DEFAULT 1);
            CREATE TABLE IF NOT EXISTS job_company_screening(job_id TEXT,kind TEXT,keep INTEGER NOT NULL CHECK(keep IN (0,1)),
                fingerprint TEXT NOT NULL,policy TEXT NOT NULL,reviewed_at REAL NOT NULL,PRIMARY KEY(job_id,kind));
            CREATE TABLE IF NOT EXISTS job_details(job_id TEXT PRIMARY KEY,url TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('ok','unsupported','missing','error')),
                fetched_at REAL NOT NULL,attempts INTEGER NOT NULL DEFAULT 1,
                facts TEXT,facts_policy TEXT,facts_at REAL,text TEXT NOT NULL DEFAULT '',reader TEXT);
            CREATE TABLE IF NOT EXISTS decisions(judgment TEXT NOT NULL,policy TEXT NOT NULL,input TEXT NOT NULL,
                choice TEXT,confidence REAL,decided_at REAL NOT NULL,PRIMARY KEY(judgment,policy,input));
            CREATE TABLE IF NOT EXISTS company_directions(company_key TEXT PRIMARY KEY,name TEXT NOT NULL,
                choice TEXT,probabilities TEXT,basis TEXT NOT NULL CHECK(basis IN ('name','description','owner')),
                actor TEXT NOT NULL,policy TEXT NOT NULL,decided_at REAL NOT NULL,version INTEGER NOT NULL DEFAULT 1);
            CREATE TABLE IF NOT EXISTS h1b_years(fiscal_year INTEGER PRIMARY KEY,employers INTEGER NOT NULL,
                fetched_at REAL NOT NULL);
            CREATE TABLE IF NOT EXISTS h1b_employers(fiscal_year INTEGER NOT NULL,key TEXT NOT NULL,name TEXT NOT NULL,
                new_hires INTEGER NOT NULL,approvals INTEGER NOT NULL,PRIMARY KEY(fiscal_year,key));
            CREATE INDEX IF NOT EXISTS h1b_employer_key ON h1b_employers(key);
            CREATE TABLE IF NOT EXISTS company_h1b(company_key TEXT PRIMARY KEY,name TEXT NOT NULL,employer_key TEXT,
                employer_name TEXT,basis TEXT NOT NULL CHECK(basis IN ('name','judged','none','unknown')),confidence REAL,
                named TEXT NOT NULL,years TEXT NOT NULL,policy TEXT NOT NULL,decided_at REAL NOT NULL);
            """)
            c.execute('CREATE TABLE IF NOT EXISTS schema_migrations(name TEXT PRIMARY KEY,created REAL,report TEXT NOT NULL)')
            # The posting reader and its version that last read a posting.
            if 'reader' not in {r[1] for r in c.execute('PRAGMA table_info(job_details)')}:
                c.execute('ALTER TABLE job_details ADD COLUMN reader TEXT')
            if not c.execute('SELECT 1 FROM schema_migrations WHERE name=?', ('search-index-backfill-v1',)).fetchone():
                self._fill_search_index(c)
                c.execute('INSERT INTO schema_migrations VALUES(?,?,?)', ('search-index-backfill-v1',time.time(),'{"initialized":true}'))
        from .workday_identity import initialize as initialize_workday
        with self.connect() as c:
            initialize_workday(c)
            from .smartrecruiters_identity import initialize as initialize_posting_aliases
            initialize_posting_aliases(c)
            from .public_posting_identity import initialize as initialize_public_postings
            initialize_public_postings(c)
        from .application_schema import initialize
        initialize(self)
        from .comeet_identity import migrate_source_variants
        from .cross_platform_identity import initialize as initialize_cross_platform
        from .job_duplicates import migrate_verified_sources
        from .oracle_identity import migrate as migrate_oracle
        from .workday_identity import migrate_requisition_case, migrate_shared_keys
        with self.connect(True) as c:
            migrate_shared_keys(c)
            migrate_requisition_case(c)
            migrate_source_variants(c)
            migrate_verified_sources(c)
            migrate_oracle(c)
            initialize_cross_platform(c)
            from .ashby_identity import initialize as initialize_ashby
            initialize_ashby(c)
            from .job_match import link_legacy_avature_keys
            link_legacy_avature_keys(c)
        if new_database:
            from .release_compatibility import SUBMISSIONS, DIAGNOSTICS
            with self.connect(True) as c:
                c.execute('INSERT OR IGNORE INTO schema_migrations VALUES(?,?,?)', (SUBMISSIONS, time.time(), '{"initialized":true}'))
                c.execute('CREATE TABLE IF NOT EXISTS diagnostic_migrations(name TEXT PRIMARY KEY,report TEXT NOT NULL)')
                c.execute('INSERT OR IGNORE INTO diagnostic_migrations VALUES(?,?)', (DIAGNOSTICS, '{"initialized":true}'))
        from .job_titles import initialize as initialize_titles
        with self.connect() as c:
            initialize_titles(c)
        from .board_index import initialize as initialize_board
        with self.connect(True) as c:
            initialize_board(c)
            # The native board seeks by publication date and job ID. This access
            # path does not change the versioned board payloads.
            c.execute("""CREATE INDEX IF NOT EXISTS board_jobs_posted
                ON board_jobs(kind,active,json_extract(payload,'$.posted_at') DESC,job_id)""")
            c.execute("""CREATE INDEX IF NOT EXISTS board_jobs_membership
                ON board_jobs(kind,active,job_id,foreign_only)""")
            c.execute("""CREATE INDEX IF NOT EXISTS board_jobs_company
                ON board_jobs(kind,company_key,job_id,active)""")
        self._board_ready = True

    @staticmethod
    def _fill_search_index(c):
        c.execute("""INSERT OR IGNORE INTO search_index SELECT stream,source_id,job_id,
                json_extract(payload,'$.source'),json_extract(payload,'$.kind'),json_extract(payload,'$.category'),
                lower(json_extract(payload,'$.title') || ' ' || json_extract(payload,'$.company') || ' ' || coalesce(json_extract(payload,'$.description'),'')),
                lower(json_extract(payload,'$.locations')),json_extract(payload,'$.h1b'),
                coalesce(json_extract(payload,'$.active'),1),coalesce(json_extract(payload,'$.visible'),1),
                json_extract(payload,'$.posted_at') FROM observations
                WHERE present=1 OR stream NOT IN ('simplify:newgrad','simplify:internship')""")

    def rebuild_search_index(self):
        """Explicit repair; daily ingestion maintains the index incrementally."""
        with self.connect(True) as c:
            c.execute('DELETE FROM search_index')
            self._fill_search_index(c)
            return {'indexed':c.execute('SELECT count(*) FROM search_index').fetchone()[0]}

    @contextmanager
    def connect(self, write=False, *, read_only=False, board_snapshot=False):
        from .request_budget import DEADLINE, BudgetExceeded, remaining
        if write and (read_only or board_snapshot):
            raise ValueError("A read-only connection cannot start a write")
        deadline = DEADLINE.get()
        opened, began = time.monotonic(), None
        c = sqlite3.connect(self.path, timeout=remaining())
        try:
            c.row_factory = sqlite3.Row
            c.execute("PRAGMA foreign_keys=ON")
            if deadline is not None:
                c.set_progress_handler(lambda: int(time.monotonic() >= deadline), 1000)
            if write:
                c.execute("BEGIN IMMEDIATE")
                began = time.monotonic()
            if self._board_ready and not read_only:
                from .board_index import pending, refresh
                if pending(c):
                    # If a collector holds the writer, browse the last committed
                    # board and leave due jobs queued for the next refresh.
                    if board_snapshot:
                        c.execute('PRAGMA busy_timeout=0')
                    try:
                        if not write:
                            c.execute('BEGIN IMMEDIATE')
                    except sqlite3.OperationalError as error:
                        if not board_snapshot or error.sqlite_errorcode != sqlite3.SQLITE_BUSY:
                            raise
                    else:
                        refresh(c)
                        if not write:
                            c.commit()
            if read_only or board_snapshot:
                c.execute("PRAGMA query_only=ON")
            if board_snapshot:
                c.execute("BEGIN")
            yield c
            if self._board_ready and not (read_only or board_snapshot) and c.total_changes:
                refresh(c)
            if deadline is not None:
                c.execute('PRAGMA busy_timeout=' + str(max(1, int(remaining() * 1000))))
            c.commit()
        except Exception as error:
            c.set_progress_handler(None, 0)
            c.rollback()
            if isinstance(error, sqlite3.OperationalError) and deadline is not None and (
                    str(error) == 'interrupted' or 'locked' in str(error) and time.monotonic() >= deadline - .01):
                raise BudgetExceeded('request_budget_exceeded') from None
            raise
        finally:
            if not read_only:
                _report_slow_write(opened, began, write, c.total_changes)
            c.close()

    def ingest(self, stream, observations, run_id, *, scoped_only=False, redirects=()):
        if scoped_only and stream not in STREAM_IDS:
            raise ValueError("Source is outside the approved repositories")
        observations = tuple(observations)
        if not observations:
            raise ValueError("Empty source snapshot; old data retained for inspection")
        from .job_match import job_key, job_index
        urls = {row.get('apply_url') for row in observations}
        raw_keys = {url: job_key(url) for url in urls}
        source_ids = json.dumps([str(row['source_id']) for row in observations])
        now = time.time()
        accepted = 0
        accepted_ids = set()
        accepted_sources = set()
        with self.connect(True) as c:
            from .cross_platform_identity import apply_redirects, apply_reviewed
            from .comeet_identity import remember_source_key, remember_source_variant
            from .job_duplicates import preferred_job
            from .verified_postings import canonical_map, canonical_key
            apply_reviewed(c, observations)
            apply_redirects(c, redirects)
            from .ashby_identity import link_rows
            link_rows(c, raw_keys.values())
            for raw in set(raw_keys.values()):
                if raw and '","exact",' in raw and 'uid=' in raw:
                    remember_source_key(c, raw)
            mapping = canonical_map(c)
            for raw in set(raw_keys.values()) - mapping.keys():
                if raw and (target := canonical_key(raw, c, mapping=mapping)) != raw:
                    mapping[raw] = target
            keys = {mapping.get(k, k) for k in raw_keys.values()}
            matches = job_index(c, mapping=mapping, keys=keys)
            # Resolve aliases before taking this snapshot. A duplicate ID later
            # in the feed must see the earlier row's corrected payload.
            prior = {row['source_id']: row for row in c.execute("""
                SELECT o.source_id, o.payload, o.job_id, s.job_id AS indexed, j.identity
                  FROM observations o
                  LEFT JOIN search_index s USING(stream,source_id)
                  LEFT JOIN jobs j ON j.id=o.job_id
                 WHERE o.stream=? AND o.source_id IN (SELECT value FROM json_each(?))
            """, (stream, source_ids))}
            unchanged = set()
            for observation in observations:
                observation = dict(observation)
                source_id = observation['source_id']
                previous = prior.get(str(source_id))
                old = json.loads(previous['payload']) if previous else {}
                if observation.get("time_precision") == "approximate_day" and old.get("posted_at") and observation.get("posted_at"):
                    observation["posted_at"] = min(old["posted_at"], observation["posted_at"])
                if scoped_only and observation.get("posted_at") is not None and observation["posted_at"] > now:
                    continue
                accepted += 1
                accepted_sources.add(source_id)
                url = observation.get('apply_url')
                if old.get('apply_url') and old['apply_url'] != url:
                    remember_source_variant(c, old['apply_url'])
                raw = raw_keys[url]
                match_key = mapping.get(raw, raw)
                candidates = matches.get(match_key)
                if candidates:
                    # Keep this source stable until reconciliation checks the
                    # whole identity group's history/reset/undo constraints.
                    if len(candidates) == 1:
                        jid = next(iter(candidates))
                    else:
                        jid = previous['job_id'] if previous and previous['job_id'] in candidates else preferred_job(c, candidates)
                    key = (previous['identity'] if previous and previous['job_id'] == jid and previous['identity']
                           else c.execute('SELECT identity FROM jobs WHERE id=?', (jid,)).fetchone()[0])
                else:
                    key = raw or source_identity(observation)
                    jid = stable_id(key)
                    alias = c.execute('SELECT canonical_id FROM job_aliases WHERE alias_id=?', (jid,)).fetchone()
                    if alias:
                        jid = alias[0]
                        key = c.execute('SELECT identity FROM jobs WHERE id=?', (jid,)).fetchone()[0]
                if match_key:
                    matches.setdefault(match_key, set()).add(jid)
                accepted_ids.add(jid)
                c.execute("""INSERT INTO jobs(id,identity,first_seen,last_seen,job_key) VALUES(?,?,?,?,?)
                    ON CONFLICT(id) DO UPDATE SET last_seen=excluded.last_seen,job_key=excluded.job_key""", (jid, key, now, now, match_key))
                c.execute("""INSERT INTO application_links(job_id,job_key,updated) VALUES(?,?,?)
                    ON CONFLICT(job_id) DO UPDATE SET job_key=excluded.job_key
                    WHERE application_links.entry_id IS NULL AND application_links.job_key IS NOT excluded.job_key""", (jid, match_key, now))
                payload = encoded(observation)
                # A verified alias can change the job even when the feed is identical.
                if previous and previous['job_id'] == jid == previous['indexed'] and previous['payload'] == payload:
                    unchanged.add(str(source_id))
                    continue
                unchanged.discard(str(source_id))
                prior[str(source_id)] = dict(payload=payload, job_id=jid, indexed=jid, identity=key)
                c.execute("INSERT INTO observations VALUES(?,?,?,?,?,?,1) ON CONFLICT(stream,source_id) DO UPDATE SET job_id=excluded.job_id,payload=excluded.payload,last_seen=excluded.last_seen,present=1",
                          (stream, source_id, jid, payload, now, now))
                c.execute("INSERT OR IGNORE INTO snapshots VALUES(?,?,?,?,?)", (stream, source_id, hashlib.sha256(payload.encode()).hexdigest(), now, payload))
                c.execute("""INSERT INTO search_index VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(stream,source_id)
                    DO UPDATE SET job_id=excluded.job_id,source=excluded.source,kind=excluded.kind,category=excluded.category,
                    title_company=excluded.title_company,locations=excluded.locations,h1b=excluded.h1b,
                    active=excluded.active,visible=excluded.visible,posted_at=excluded.posted_at""",
                    (stream, source_id, jid, observation["source"], observation["kind"], observation.get("category", ""),
                     (observation["title"] + " " + observation["company"] + " " + observation.get("description", "")).casefold(),
                     " ".join(observation.get("locations", [])).casefold(), observation.get("h1b"),
                     observation.get("active", True), observation.get("visible", True), observation.get("posted_at")))
            if unchanged:
                c.execute("""UPDATE observations SET last_seen=?,present=1 WHERE stream=?
                          AND source_id IN (SELECT value FROM json_each(?))""",
                          (now, stream, json.dumps(sorted(unchanged))))
            c.execute('''UPDATE observations SET present=0 WHERE stream=? AND present=1
                AND source_id NOT IN (SELECT value FROM json_each(?))''',(stream,json.dumps(sorted(accepted_sources))))
            if scoped_only:
                from .screening import screen_titles
                screen_titles(c, accepted_ids, now)
            from .application_records import reconcile
            reconcile(c, accepted_ids, index=matches, mapping=mapping)
            c.execute("INSERT INTO source_health VALUES(?,?,?,?,?,?) ON CONFLICT(stream) DO UPDATE SET last_attempt=excluded.last_attempt,last_success=excluded.last_success,count=excluded.count,error=NULL,run_id=excluded.run_id", (stream, now, now, accepted, None, run_id))
        return accepted

    def screen_titles(self):
        """Backfill the same title rules for already synchronized, untouched roles."""
        from .screening import screen_titles
        with self.connect(True) as c:
            return screen_titles(c)

    def source_error(self, stream, error, run_id):
        with self.connect(True) as c:
            c.execute("INSERT INTO source_health VALUES(?,?,NULL,0,?,?) ON CONFLICT(stream) DO UPDATE SET last_attempt=excluded.last_attempt,error=excluded.error,run_id=excluded.run_id", (stream, time.time(), error[:500], run_id))

    def source_health(self):
        with self.connect(read_only=True) as c:
            return source_health(c)

    def health(self):
        with self.connect(read_only=True) as c:
            return {"sources": source_health(c), "jobs": c.execute("SELECT count(*) FROM jobs").fetchone()[0],
                    "observations": c.execute("SELECT count(*) FROM observations").fetchone()[0], "expected_streams": len(STREAM_IDS),
                    "storage": self.storage_health()}

    def storage_health(self):
        free = shutil.disk_usage(self.path.parent).free
        return {"database_bytes": self.path.stat().st_size, "disk_free_bytes": free,
                "low_disk": free < 1024 ** 3, "snapshot_retention_days": 30}

    def prune_snapshots(self):
        # Keep the current source payload even when it has not changed for 30 days.
        with self.connect(True) as c:
            return c.execute("""DELETE FROM snapshots WHERE observed_at<? AND NOT EXISTS
                (SELECT 1 FROM observations o WHERE o.stream=snapshots.stream
                 AND o.source_id=snapshots.source_id AND o.payload=snapshots.payload)""",
                (time.time() - 30 * 86400,)).rowcount

    def get_jobs(self, ids, include_raw=False):
        if len(ids) > 100:
            raise ValueError("At most 100 job IDs")
        if not ids:
            return []
        with self.connect(read_only=True) as c:
            c.execute('BEGIN')
            requested = json.dumps(ids)
            aliases = {r['alias_id']: r['canonical_id'] for r in c.execute(
                'SELECT alias_id,canonical_id FROM job_aliases WHERE alias_id IN (SELECT value FROM json_each(?))', (requested,))}
            canonical = list(dict.fromkeys(aliases.get(jid, jid) for jid in ids))
            return self._job_rows(c, canonical, include_raw=include_raw)

    @staticmethod
    def _job_rows(c, ids, *, include_raw=False, matching_rows=None):
        selection = json.dumps(ids)
        jobs = {r['id']: dict(r) for r in c.execute("""SELECT j.*,a.status,a.version,a.detail,a.evidence
            FROM jobs j JOIN applications a ON j.id=a.job_id WHERE j.id IN (SELECT value FROM json_each(?))""", (selection,))}
        for job in jobs.values():
            job['evidence'] = json.loads(job['evidence'])
            job['all_sources'] = []
            if matching_rows is not None:
                job['matched_sources'] = []
        for source in c.execute("""SELECT rowid,* FROM observations WHERE job_id IN (SELECT value FROM json_each(?))
                                ORDER BY stream,rowid""", (selection,)):
            job = jobs.get(source['job_id'])
            if job is None: continue
            value = {**json.loads(source['payload']), **{k:source[k] for k in ('stream','first_seen','last_seen')}, 'present':bool(source['present'])}
            if not include_raw: value.pop('raw', None)
            job['all_sources'].append(value)
            if matching_rows is not None:
                value.pop('description', None)
                if source['rowid'] not in matching_rows: continue
                streams = job['matched_sources']
                if not streams:
                    job.update({k: value.get(k) for k in ('title','company','locations','kind','apply_url','source_url','posted_at','time_precision')})
                if not streams or streams[-1] != source['stream']:
                    streams.append(source['stream'])
        return [jobs[jid] for jid in ids if jid in jobs]

    def search(self, *, text="", location="", kind=None, sources=None, categories=None,
               posted_within_hours=None, active_only=True,
               statuses=None, limit=25, cursor=None):
        if not 1 <= limit <= 100:
            raise ValueError("limit must be 1..100")
        if posted_within_hours is not None and posted_within_hours <= 0:
            raise ValueError("posted_within_hours must be positive")
        if statuses is not None and not set(statuses) <= STATES:
            raise ValueError("Unknown application status")
        scope, values = discovery_scope()
        conditions = [scope, "NOT EXISTS (SELECT 1 FROM job_screening q WHERE q.job_id=s.job_id AND q.kind=s.kind AND q.state='trash')"]
        if cursor:
            conditions.append("s.job_id>?"); values.append(cursor)
        if active_only:
            conditions.append("o.present=1 AND s.active=1 AND s.visible=1")
        if location:
            conditions.append("instr(s.locations,?)>0"); values.append(location.casefold())
        if text:
            conditions.append("instr(s.title_company,?)>0"); values.append(text.casefold())
        if kind:
            conditions.append("s.kind=?"); values.append(kind)
        for column, items in [("a.status", statuses), ("s.source", sources), ("s.category", categories)]:
            if items is not None:
                conditions.append(column + " IN (" + ",".join("?" for _ in items) + ")"); values.extend(items)
        if posted_within_hours is not None:
            conditions.append("s.posted_at>=?"); values.append(time.time() - posted_within_hours * 3600)
        with self.connect(read_only=True) as c:
            c.execute('BEGIN')
            if statuses is not None and 'not_started' in statuses:
                from .dover_identity import held_jobs
                conditions.append("(a.status!='not_started' OR s.job_id NOT IN (SELECT value FROM json_each(?)))")
                values.append(json.dumps(held_jobs(c)))
            rows = c.execute("""SELECT s.job_id,json_group_array(o.rowid) AS matches
                FROM search_index s JOIN observations o USING(stream,source_id)
                JOIN applications a ON a.job_id=s.job_id WHERE """ + " AND ".join(conditions) +
                " GROUP BY s.job_id ORDER BY s.job_id LIMIT ?", [*values, limit + 1]).fetchall()
            page = rows[:limit]
            ids = [r['job_id'] for r in page]
            matches = {rowid for r in page for rowid in json.loads(r['matches'])}
            jobs = self._job_rows(c, ids, matching_rows=matches) if ids else []
            sources = source_health(c)
        return {"jobs": jobs, "next_cursor": ids[-1] if len(rows) > limit else None,
                "data_as_of": min((s["last_success"] for s in sources if s["last_success"]), default=None),
                "source_health": sources, "location_semantics": "case-insensitive substring; not geographic verification"}

    def filter_options(self):
        scope, values = discovery_scope()
        with self.connect(read_only=True) as c:
            return {"kinds": [{"value": "newgrad", "label": "全职"}, {"value": "internship", "label": "实习"}],
                    "categories": [dict(r) for r in c.execute(f"""SELECT s.source,s.kind,s.category,count(DISTINCT s.job_id) AS count
                        FROM search_index s JOIN observations o USING(stream,source_id)
                        WHERE o.present=1 AND s.active=1 AND s.visible=1
                        AND {scope} AND NOT EXISTS (SELECT 1 FROM job_screening q WHERE q.job_id=s.job_id AND q.kind=s.kind AND q.state='trash')
                        GROUP BY s.source,s.kind,s.category ORDER BY s.source,s.kind,s.category""", values)],
                    "application_statuses": sorted(STATES), "default_filters": {"sources": ["simplify", "speedyapply", "vanshb03"], "posted_within_hours": None, "location": "", "active_only": True}}

    def prune_simplify(self, stream, dry_run=False):
        """Discard unused retired source data after a successful scoped collection.

        Touched applications and their provenance remain available by job ID.
        Retired provenance is removed from discovery even with active_only=False.
        """
        if stream not in {"simplify:newgrad", "simplify:internship"}:
            raise ValueError("Only scoped Simplify streams may be pruned")
        with self.connect(True) as c:
            current = c.execute("SELECT payload FROM observations WHERE stream=? AND present=1", (stream,)).fetchall()
            health = c.execute("SELECT error FROM source_health WHERE stream=?", (stream,)).fetchone()
            if not current or not health or health[0] or any(json.loads(r[0]).get("collection_scope") not in {"readme-three-tracks-v1", "json-three-tracks-v2"} for r in current):
                raise ValueError("Successful scoped collection required before pruning")
            c.execute("""CREATE TEMP TABLE discarded AS SELECT o.stream,o.source_id,o.job_id
                FROM observations o JOIN applications a ON a.job_id=o.job_id JOIN jobs j ON j.id=o.job_id
                WHERE o.stream=? AND o.present=0 AND a.status='not_started' AND a.version=0
                AND a.detail='' AND a.evidence='[]' AND a.owner_run_id IS NULL
                AND NOT EXISTS (SELECT 1 FROM audit WHERE job_id=o.job_id)
                AND NOT EXISTS (SELECT 1 FROM job_screening WHERE job_id=o.job_id)
""", (stream,))
            result = {"stream": stream, "discarded_observations": c.execute("SELECT count(*) FROM discarded").fetchone()[0],
                      "retired_index_entries": c.execute("""SELECT count(*) FROM search_index s JOIN observations o USING(stream,source_id)
                          WHERE o.stream=? AND o.present=0""", (stream,)).fetchone()[0], "dry_run": dry_run}
            if not dry_run:
                c.execute("DELETE FROM search_index WHERE stream=? AND source_id IN (SELECT source_id FROM observations WHERE stream=? AND present=0)", (stream, stream))
                c.execute("DELETE FROM snapshots WHERE (stream,source_id) IN (SELECT stream,source_id FROM discarded)")
                c.execute("DELETE FROM observations WHERE (stream,source_id) IN (SELECT stream,source_id FROM discarded)")
                # Shared-source jobs and all application history survive.
                orphaned = "SELECT job_id FROM discarded WHERE NOT EXISTS (SELECT 1 FROM observations o WHERE o.job_id=discarded.job_id)"
                c.execute("DELETE FROM jobs WHERE id IN (" + orphaned + ")")
            return result

    def _idem(self, c, key, payload):
        if not 8 <= len(key) <= 200:
            raise ValueError("idempotency_key must contain 8..200 characters")
        digest = hashlib.sha256(encoded(payload).encode()).hexdigest()
        old = c.execute("SELECT hash,result FROM idempotency WHERE key=?", (key,)).fetchone()
        if old and old["hash"] != digest:
            raise ValueError("Idempotency key was used for different arguments")
        return digest, json.loads(old["result"]) if old else None

    def require_current_job(self, c, jid):
        if c.execute('SELECT 1 FROM job_aliases WHERE alias_id=?', (jid,)).fetchone():
            raise ValueError('岗位已合并，请刷新列表后重试')

    def progress(self):
        with self.connect(read_only=True) as c:
            return {"counts": {r[0]: r[1] for r in c.execute("SELECT status,count(*) FROM applications WHERE job_id NOT IN (SELECT alias_id FROM job_aliases) GROUP BY status")}}

    def backup(self, destination):
        dest = Path(destination)
        if dest.resolve() == self.path.resolve():
            raise ValueError("Backup destination must differ from the live database")
        dest.parent.mkdir(parents=True, exist_ok=True)
        from .capacity import require_space
        require_space(self.path, dest.parent)
        with self.connect() as source, sqlite3.connect(dest) as target:
            source.backup(target)
            if target.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                raise ValueError("Backup integrity check failed")
        return str(dest)
