"""Bounded blocking work; each operation owns its complete SQLite transaction.

Work is kept apart by what it may wait for, so one kind of wait never holds
the workers another kind needs. Posting identity checks can fan out across
aliases. They must not occupy the workers for Profile and answer reads."""
import asyncio
import logging
import sqlite3
import time
from contextvars import ContextVar
from functools import wraps
from weakref import WeakKeyDictionary

from anyio import CapacityLimiter, to_thread

# A request that measures itself: [seconds spent waiting for a free worker].
WAITED = ContextVar('worker_wait', default=None)


def _worker_pool(capacity):
    pools = WeakKeyDictionary()

    async def run(function, *args, **kwargs):
        loop = asyncio.get_running_loop()
        limiter = pools.get(loop)
        if limiter is None:
            limiter = pools[loop] = CapacityLimiter(capacity)
        meter, queued = WAITED.get(), time.monotonic()

        def call():
            if meter is not None:
                meter[0] += time.monotonic() - queued
            return function(*args, **kwargs)
        return await to_thread.run_sync(call, limiter=limiter)

    return run


run_sync = _worker_pool(8)
# A burst of SQLite write waiters can occupy every ordinary worker. Reads never
# wait for a writer, so they keep their own workers and stay available.
run_read = _worker_pool(8)
# Resolve bursts independently. Bound concurrent SQLite lookups instead of
# competing for the short reads or for workers waiting on the writer.
run_lookup = _worker_pool(4)
# Writes nobody is waiting on take turns here: the database allows one writer,
# and a queue of them holds no worker a request needs.
run_write = _worker_pool(1)
# Work that may wait on an outside service, or record something before it answers.
run_outside = _worker_pool(16)


logger = logging.getLogger(__name__)
# A write that could not be made for this long is given up and named in the log.
WRITE_BEHIND_SECONDS = 900


def _attempt(batch):
    """Make the writes the database allows now; return the ones that still wait."""
    for index, (write, queued) in enumerate(batch):
        name = getattr(getattr(write, 'func', write), '__qualname__', 'write')
        if time.monotonic() - queued > WRITE_BEHIND_SECONDS:
            logger.warning('write_behind_dropped %s', name)
            continue
        try:
            write()
        except TimeoutError:
            return batch[index:]
        except sqlite3.OperationalError as error:
            if 'locked' in str(error) or 'busy' in str(error):
                return batch[index:]
            logger.warning('write_behind_failed %s: %s', name, type(error).__name__)
        except Exception as error:
            logger.warning('write_behind_failed %s: %s', name, type(error).__name__)
    return []


class WriteBehind:
    """Writes no request waits for. They queue in this process and are made in
    order when the database's one writer is free, so a long writer elsewhere
    delays all of them once and delays no request."""
    retry_seconds = 1.0

    def __init__(self):
        self.queue, self.task, self.pending = [], None, 0

    def add(self, write):
        """write() makes one complete transaction of its own."""
        self.queue.append((write, time.monotonic()))
        self.pending += 1
        if self.task is None or self.task.done():
            self.task = asyncio.create_task(self._drain())

    async def _drain(self):
        while self.queue:
            batch, self.queue = self.queue, []
            try:
                waiting = await run_write(_attempt, batch)
            except BaseException:
                self.queue = batch + self.queue
                raise
            # A batch in the worker can still be waiting for the database.
            self.pending -= len(batch) - len(waiting)
            if waiting:
                self.queue = waiting + self.queue
                await asyncio.sleep(self.retry_seconds)

    async def written(self):
        """Return once everything queued so far has been written or given up."""
        while self.task is not None and not self.task.done():
            await asyncio.shield(self.task)


def worker(function):
    @wraps(function)
    async def dispatch(*args, **kwargs):
        return await run_sync(function, *args, **kwargs)
    return dispatch
