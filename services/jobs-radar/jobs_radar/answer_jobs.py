"""Short HTTP exchanges around long answers; never replay interrupted model work.

A task lives in this process from its first request to its result, so starting
it and reading its state never wait for the database. Its row follows behind:
once written, a later process finds the task there and does not run it again."""
import asyncio
import hashlib
import json
import os
import time
import uuid
from functools import partial
from .async_work import WAITED, WriteBehind, run_read
from .answer_timing import CURRENT, DEFERRED

ANSWER_TIMEOUT_SECONDS = 120
QUEUE_TIMEOUT_SECONDS = 480
DEFAULT_CONCURRENT_BATCHES = 16
# A finished task answers from this process for as long as its client may ask again.
REMEMBERED_SECONDS = 3600
INTERRUPTED = {'error':'回答任务已中断，请检查后重试'}


class AnswerJobs:
    def __init__(self, store, answers):
        self.store, self.answers, self.tasks = store, answers, {}
        self.jobs, self.behind = {}, WriteBehind()
        concurrency = int(os.environ.get('JOBS_ANSWER_CONCURRENCY', DEFAULT_CONCURRENT_BATCHES))
        if concurrency < 1:
            raise ValueError('JOBS_ANSWER_CONCURRENCY must be a positive integer')
        self.slots = asyncio.Semaphore(concurrency)
        with store.connect(True) as c:
            c.execute('CREATE TABLE IF NOT EXISTS answer_jobs(id TEXT PRIMARY KEY,digest TEXT NOT NULL,created REAL NOT NULL,state TEXT NOT NULL,result TEXT)')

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

    def _begin(self, request_id, payload, digest, created):
        cutoff = time.time() - REMEMBERED_SECONDS
        for finished in [key for key, job in self.jobs.items() if job['state'] != 'pending' and job['finished'] < cutoff]:
            del self.jobs[finished]
        job = self.jobs[request_id] = {'digest':digest,'created':created,'state':'pending','result':None,
                                       'ready':asyncio.Event()}
        task = asyncio.create_task(self._run(request_id, payload))
        self.tasks[request_id] = task
        task.add_done_callback(lambda _: self.tasks.pop(request_id, None))
        return job

    def _stored(self, request_id):
        with self.store.connect(read_only=True) as c:
            return c.execute('SELECT * FROM answer_jobs WHERE id=?', (request_id,)).fetchone()

    @staticmethod
    def _orphaned(row):
        # A pending row this process does not hold belongs to one that ended.
        return row['state'] == 'pending' and time.time() - row['created'] > 120

    def _expire(self, request_id):
        # Recheck under the lock so a result committed meanwhile is never overwritten.
        with self.store.connect(True) as c:
            c.execute("UPDATE answer_jobs SET state='failed',result=? WHERE id=? AND state='pending' AND created<?",
                      (json.dumps(INTERRUPTED), request_id, time.time()-120))
            return c.execute('SELECT * FROM answer_jobs WHERE id=?', (request_id,)).fetchone()

    def _insert(self, request_id, digest, created):
        """Write a new task's row. An existing row is left and its digest returned."""
        with self.store.connect(True) as c:
            c.execute('DELETE FROM answer_jobs WHERE created<?', (time.time()-86400,))
            row = c.execute('SELECT digest FROM answer_jobs WHERE id=?', (request_id,)).fetchone()
            if not row:
                c.execute('INSERT INTO answer_jobs VALUES(?,?,?,?,NULL)', (request_id,digest,created,'pending'))
        return row['digest'] if row else None

    def _write_row(self, request_id):
        """Bring the task's row up to its state in this process. A finished row is never changed."""
        job = self.jobs.get(request_id)
        if job is None:
            return
        digest, created, state, result = job['digest'], job['created'], job['state'], job['result']
        with self.store.connect(True) as c:
            if state == 'pending':
                c.execute('DELETE FROM answer_jobs WHERE created<?', (time.time()-86400,))
            c.execute("""INSERT INTO answer_jobs VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE
                SET state=excluded.state,result=excluded.result WHERE answer_jobs.state='pending'""",
                      (request_id, digest, created, state, json.dumps(result, ensure_ascii=False) if result else None))

    def _row_status(self, request_id, row):
        return self._shown(request_id, row['state'], json.loads(row['result']) if row['result'] else None)

    def status(self, request_id):
        request_id = self._identifier(request_id)
        job = self._live(request_id)
        if job is not None:
            return self._shown(request_id, job['state'], job['result'])
        row = self._stored(request_id)
        if not row:
            raise ValueError('回答任务不存在，请重新开始填写')
        if self._orphaned(row):
            row = self._expire(request_id)
        return self._row_status(request_id, row)

    def start(self, payload):
        """Synchronous entrypoint for local callers already on a loop: the row is written before it returns."""
        request_id, payload, digest = self._identify(payload)
        if self._live(request_id, digest) is None:
            created = time.time()
            stored = self._insert(request_id, digest, created)
            if stored is None:
                self._begin(request_id, payload, digest, created)
            elif stored != digest:
                raise ValueError('回答任务标识已被其他题目使用')
        return self.status(request_id)

    def _earlier(self, request_id, row, digest=None):
        """The state of a task this process does not hold."""
        if not row:
            raise ValueError('回答任务不存在，请重新开始填写')
        if digest is not None and row['digest'] != digest:
            raise ValueError('回答任务标识已被其他题目使用')
        if self._orphaned(row):
            self.behind.add(partial(self._expire, request_id))
            return self._shown(request_id, 'failed', INTERRUPTED)
        return self._row_status(request_id, row)

    async def start_async(self, payload, *, wait=0, translate_on_review=False):
        request_id, payload, digest = self._identify(payload)
        # Delivery preferences do not change the identity of a retried answer.
        if translate_on_review:
            payload['translationJob'] = request_id
        job = self._live(request_id, digest)
        if job is None:
            # A task an earlier process took is never run again.
            row = await run_read(self._stored, request_id)
            # A retry of the same request may have started it during that read.
            job = self._live(request_id, digest)
            if job is None:
                if row:
                    return self._earlier(request_id, row, digest)
                job = self._begin(request_id, payload, digest, time.time())
                self.behind.add(partial(self._write_row, request_id))
        # A disconnected client or expired wait leaves the provider running.
        # The task itself can outlive the answer while SQLite is busy.
        if wait and job['state'] == 'pending':
            try:
                async with asyncio.timeout(wait):
                    await job['ready'].wait()
            except TimeoutError:
                pass
        return self._shown(request_id, job['state'], job['result'])

    async def status_async(self, request_id):
        request_id = self._identifier(request_id)
        job = self._live(request_id)
        if job is None:
            row = await run_read(self._stored, request_id)
            job = self._live(request_id)
            if job is None:
                return self._earlier(request_id, row)
        return self._shown(request_id, job['state'], job['result'])

    async def _run(self, request_id, payload):
        timings, writes = {}, []
        token, deferred = CURRENT.set(timings), DEFERRED.set(writes)
        WAITED.set(None)  # the request that started this task measures only itself
        state = 'completed'
        started = time.monotonic()
        queued_ms = None
        def failed(message, error):
            # wait_for keeps the cancelled coroutine's exception as its cause.
            usage = getattr(error, 'answer_usage', None) or getattr(error.__cause__, 'answer_usage', None)
            return {'error': message, **({'answerUsage': usage} if usage else {})}
        try:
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
        except TimeoutError as error:
            state, result = 'failed', failed('回答超时，当前填写内容已保留，请重试', error)
        except asyncio.CancelledError as error:
            state, result = 'failed', failed(INTERRUPTED['error'], error)
        except (ValueError, KeyError, TypeError) as error:
            state, result = 'failed', failed(str(error)[:600], error)
        except Exception:
            state, result = 'failed', {'error':'回答任务失败，未填入任何答案'}
        elapsed_ms = (time.monotonic()-started)*1000
        if queued_ms is None: queued_ms = elapsed_ms
        timings.update(queueMs=queued_ms,processingMs=elapsed_ms-queued_ms)
        result['answerTimings'] = {key:min(86_400_000,max(0,round(value))) for key,value in timings.items()}
        CURRENT.reset(token)
        DEFERRED.reset(deferred)
        # The client reads the result from here at once. Its row, then the
        # records the answer collected, follow when the database is free.
        self.jobs[request_id].update(state=state, result=json.loads(json.dumps(result, ensure_ascii=False)),
                                     finished=time.time())
        self.jobs[request_id]['ready'].set()
        self.behind.add(partial(self._write_row, request_id))
        for write in writes:
            self.behind.add(write)
        await self.behind.written()
