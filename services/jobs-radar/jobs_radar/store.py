import hashlib
import json
import logging
import shutil
import sqlite3
import sys
import time
from contextlib import contextmanager
from pathlib import Path

from .scope import source_health
from .database import encoded, fill_search_index, initialize
from .scope import STREAM_IDS
from . import job_search
from .job_ingest import ingest as ingest_source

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


class Store:
    def __init__(self, path, *, ready=False):
        self._board_ready = False
        self.path = Path(path)
        self.ready = ready
        self.starting = False
        if ready:
            from .database import require_current
            require_current(self.path)
        else:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            initialize(self)
        self._board_ready = True

    def rebuild_search_index(self):
        """Explicit repair; daily ingestion maintains the index incrementally."""
        with self.connect(True) as c:
            c.execute('DELETE FROM search_index')
            fill_search_index(c)
            return {'indexed':c.execute('SELECT count(*) FROM search_index').fetchone()[0]}

    @contextmanager
    def connect(self, write=False, *, read_only=False, board_snapshot=False):
        from .request_budget import DEADLINE, BudgetExceeded, remaining
        if self.starting and not write:
            read_only = True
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
        return ingest_source(self.connect, stream, observations, run_id, scoped_only=scoped_only, redirects=redirects)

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
        return job_search.get_jobs(self.connect, ids, include_raw)

    def search(self, *, text="", location="", kind=None, sources=None, categories=None,
               posted_within_hours=None, active_only=True,
               statuses=None, limit=25, cursor=None):
        return job_search.search(self.connect, text=text, location=location, kind=kind, sources=sources, categories=categories,
                                 posted_within_hours=posted_within_hours, active_only=active_only,
                                 statuses=statuses, limit=limit, cursor=cursor)

    def filter_options(self):
        return job_search.filter_options(self.connect)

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
