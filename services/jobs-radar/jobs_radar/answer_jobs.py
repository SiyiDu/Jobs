"""Short HTTP exchanges around long answers; never replay interrupted model work.

The serving process owns live tasks. A temporary receipt bridges the gap
between starting a provider and committing its result to the main database."""
import asyncio
import hashlib
import json
import os
import re
import time
import uuid
from functools import partial
from .async_work import WAITED, WriteBehind, run_read
from .answer_timing import CURRENT, DEFERRED, TOKENS, answer_durations

ANSWER_TIMEOUT_SECONDS = 120
QUEUE_TIMEOUT_SECONDS = 480
DEFAULT_CONCURRENT_BATCHES = 16
# Bound retained work, never the number of requests received in an hour.
MAX_PENDING_BATCHES = 64
MAX_PENDING_WRITES = 256
# A finished task answers from this process for as long as its client may ask again.
REMEMBERED_SECONDS = 3600
INTERRUPTED = {'error':'回答任务已中断，请检查后重试'}


def answer_failure(error):
    if isinstance(error, TimeoutError):
        message = '回答超时，当前填写内容已保留，请重试'
    elif isinstance(error, asyncio.CancelledError):
        message = INTERRUPTED['error']
    elif isinstance(error, (ValueError, KeyError, TypeError)):
        message = str(error)[:600]
    else:
        return {'error': '回答任务失败，未填入任何答案'}
    # asyncio.wait_for can wrap a cancellation with provider usage attached.
    usage = getattr(error, 'answer_usage', None) or getattr(error.__cause__, 'answer_usage', None)
    return {'error': message, **({'answerUsage': usage} if usage else {})}


class AnswerQueueFull(Exception):
    pass


class AnswerJobs:
    def __init__(self, store, answers):
        self.store, self.answers, self.tasks = store, answers, {}
        self.jobs, self.behind = {}, WriteBehind()
        concurrency = int(os.environ.get('JOBS_ANSWER_CONCURRENCY', DEFAULT_CONCURRENT_BATCHES))
        if concurrency < 1:
            raise ValueError('JOBS_ANSWER_CONCURRENCY must be a positive integer')
        self.slots = asyncio.Semaphore(concurrency)
        self.limit = max(concurrency, MAX_PENDING_BATCHES)
        self.receipts = store.path.with_name(store.path.name + '.answer-jobs')
        self.receipts.mkdir(mode=0o700, exist_ok=True)
        pending = [p for p in self.receipts.glob('*.pending') if p.is_file() and not p.is_symlink()]
        if store.ready and not pending:
            return
        with store.connect(True) as c:
            if not store.ready:
                c.execute('CREATE TABLE IF NOT EXISTS answer_jobs(id TEXT PRIMARY KEY,digest TEXT NOT NULL,created REAL NOT NULL,state TEXT NOT NULL,result TEXT)')
            # A crash may leave a receipt on either side of COMMIT. A stored
            # result always wins, even if its receipt survived too.
            for path in pending:
                with path.open('rb') as f:
                    raw = f.read(65)
                # A torn receipt still fences its ID, but has no usable digest.
                digest = raw.decode() if re.fullmatch(rb'[0-9a-f]{64}', raw) else ''
                c.execute('INSERT OR IGNORE INTO answer_jobs VALUES(?,?,?,?,?)',
                          (path.stem, digest, path.stat().st_mtime, 'failed', json.dumps(INTERRUPTED)))
        for path in pending:
            path.unlink(missing_ok=True)

    @staticmethod
    def _identifier(request_id):
        if not isinstance(request_id, str):
            raise ValueError('Invalid answer request ID')
        return str(uuid.UUID(request_id))

    @staticmethod
    def _shown(request_id, state, result):
        return {'requestId':request_id,'state':state,**({'result':result} if result else {})}

    def _identify(self, payload):
        if not isinstance(payload, dict):
            raise ValueError('Invalid answer request')
        payload = dict(payload)
        request_id = self._identifier(payload.pop('requestId', None))
        digest = hashlib.sha256(json.dumps(payload,sort_keys=True,ensure_ascii=False).encode()).hexdigest()
        return request_id, payload, digest

    def _live(self, request_id, digest=None):
        """This process's task; None for one only the database may know."""
        job = self.jobs.get(request_id)
        if job is not None and digest is not None and job['digest'] != digest:
            raise ValueError('回答任务标识已被其他题目使用')
        return job

    def _admit(self):
        if len(self.tasks) >= self.limit or self.behind.pending >= MAX_PENDING_WRITES:
            raise AnswerQueueFull('回答任务较多，当前填写内容已保留，请稍后重试')

    def _begin(self, request_id, payload, digest, created, receipt=None):
        cutoff = time.time() - REMEMBERED_SECONDS
        for finished in [key for key, job in self.jobs.items() if job['state'] != 'pending' and job['finished'] < cutoff]:
            del self.jobs[finished]
        job = self.jobs[request_id] = {'digest':digest,'created':created,'state':'pending','result':None,
                                       'ready':asyncio.Event()}
        task = asyncio.create_task(self._run(request_id, payload, receipt))
        self.tasks[request_id] = task
        task.add_done_callback(lambda _: self.tasks.pop(request_id, None))
        return job

    def _stored(self, request_id):
        with self.store.connect(read_only=True) as c:
            return c.execute('SELECT * FROM answer_jobs WHERE id=?', (request_id,)).fetchone()

    def _expire(self, request_id):
        # Recheck under the lock so a result committed meanwhile is never overwritten.
        with self.store.connect(True) as c:
            c.execute("UPDATE answer_jobs SET state='failed',result=? WHERE id=? AND state='pending' AND created<?",
                      (json.dumps(INTERRUPTED), request_id, time.time()-120))
            return c.execute('SELECT * FROM answer_jobs WHERE id=?', (request_id,)).fetchone()

    @staticmethod
    def _reserve(receipt, digest):
        # Never overwrite a receipt, even if the database remained unavailable
        # longer than both the write queue and the in-memory result.
        with os.fdopen(os.open(receipt, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as f:
            f.write(digest)
            f.flush()
            os.fsync(f.fileno())

    def _write_tokens(self, request_id, usage, calls):
        """What the task's provider calls read and wrote, for later accounting. Counts only."""
        with self.store.connect(True) as c:
            c.execute("INSERT INTO audit(event,actor,created,payload) VALUES('answer_tokens','answers',?,?)",
                      (time.time(), json.dumps({'requestId': request_id, 'answerUsage': usage, 'calls': calls})))

    def _write_row(self, request_id, job, receipt):
        """Commit the final result before removing its temporary receipt."""
        with self.store.connect(True) as c:
            c.execute('DELETE FROM answer_jobs WHERE created<?', (time.time()-86400,))
            c.execute("""INSERT INTO answer_jobs VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE
                SET state=excluded.state,result=excluded.result
                WHERE answer_jobs.state='pending' AND answer_jobs.digest=excluded.digest""",
                      (request_id, job['digest'], job['created'], job['state'], json.dumps(job['result'], ensure_ascii=False)))
        if receipt: receipt.unlink(missing_ok=True)

    def _earlier(self, request_id, row, digest=None, *, read_only=False):
        """Read a previous process's task, including pending rows from older releases."""
        if not row:
            raise ValueError('回答任务不存在，请重新开始填写')
        if digest is not None and row['digest'] and row['digest'] != digest:
            raise ValueError('回答任务标识已被其他题目使用')
        if row['state'] == 'pending' and time.time() - row['created'] > 120:
            if read_only:
                # The row already prevents replay until normal retention cleanup.
                # Polls must not each queue another write behind a busy writer.
                return self._shown(request_id, 'failed', INTERRUPTED)
            row = self._expire(request_id)
        return self._shown(request_id, row['state'], json.loads(row['result']) if row['result'] else None)

    def status(self, request_id):
        request_id = self._identifier(request_id)
        job = self._live(request_id)
        if job is None:
            return self._earlier(request_id, self._stored(request_id))
        return self._shown(request_id, job['state'], job['result'])

    def start(self, payload):
        """Local callers commit their pending row before starting the provider."""
        request_id, payload, digest = self._identify(payload)
        job = self._live(request_id, digest)
        if job is None:
            created = time.time()
            with self.store.connect(True) as c:
                c.execute('DELETE FROM answer_jobs WHERE created<?', (created-86400,))
                row = c.execute('SELECT * FROM answer_jobs WHERE id=?', (request_id,)).fetchone()
                if not row:
                    self._admit()
                    c.execute('INSERT INTO answer_jobs VALUES(?,?,?,?,NULL)', (request_id,digest,created,'pending'))
            if row:
                return self._earlier(request_id, row, digest)
            job = self._begin(request_id, payload, digest, created)
        return self._shown(request_id, job['state'], job['result'])

    async def start_async(self, payload, *, wait=0, translate_on_review=False):
        request_id, body, digest = self._identify(payload)
        # Delivery preferences do not change the identity of a retried answer.
        if translate_on_review:
            body['translationJob'] = request_id
        return await self._request(request_id, body, digest, wait=wait)

    async def status_async(self, request_id):
        return await self._request(self._identifier(request_id))

    async def _request(self, request_id, payload=None, digest=None, *, wait=0):
        job = self._live(request_id, digest)
        if job is None:
            row = await run_read(self._stored, request_id)
            # A retry may have started this task during the read.
            job = self._live(request_id, digest)
            if job is None:
                if row or payload is None:
                    return self._earlier(request_id, row, digest, read_only=True)
                self._admit()
                job = self._begin(request_id, payload, digest, time.time(), self.receipts / (request_id + '.pending'))
        # A disconnected client or expired wait leaves the provider running.
        # The task itself can outlive the answer while SQLite is busy.
        if wait and job['state'] == 'pending':
            try:
                async with asyncio.timeout(wait):
                    await job['ready'].wait()
            except TimeoutError:
                pass
        return self._shown(request_id, job['state'], job['result'])

    async def _run(self, request_id, payload, receipt):
        job = self.jobs[request_id]
        reserved = receipt is None  # synchronous callers already committed their row
        timings, writes, calls = {}, [], []
        token, deferred, counted = CURRENT.set(timings), DEFERRED.set(writes), TOKENS.set(calls)
        WAITED.set(None)  # the request that started this task measures only itself
        state = 'completed'
        started = time.monotonic()
        queued_ms = None
        try:
            if receipt:
                await asyncio.to_thread(self._reserve, receipt, job['digest'])
                reserved = True
            # HTTP read timeouts only bound each idle interval. A slow response
            # can otherwise outlive the persisted task and keep consuming work
            # after the client has been told it failed. Preserve the existing
            # 120-second answer window. A live task owns its timeout result;
            # status only expires orphaned work, avoiding a polling race.
            await asyncio.wait_for(self.slots.acquire(), timeout=QUEUE_TIMEOUT_SECONDS)
            queued_ms = (time.monotonic() - started) * 1000
            try:
                result = await asyncio.wait_for(self.answers.generate(payload), timeout=ANSWER_TIMEOUT_SECONDS)
            finally:
                self.slots.release()
        except (Exception, asyncio.CancelledError) as error:
            state, result = 'failed', answer_failure(error)
        result['answerTimings'] = answer_durations(timings, started, queued_ms)
        CURRENT.reset(token)
        DEFERRED.reset(deferred)
        TOKENS.reset(counted)
        # The client reads the result from here at once. Its row, then the
        # records the answer collected, follow when the database is free.
        job.update(state=state, result=json.loads(json.dumps(result, ensure_ascii=False)), finished=time.time())
        job['ready'].set()
        if reserved:
            self.behind.add(partial(self._write_row, request_id, job, receipt))
        for write in writes:
            self.behind.add(write)
        if calls:
            self.behind.add(partial(self._write_tokens, request_id, result.get('answerUsage'), calls))
        await self.behind.written()
