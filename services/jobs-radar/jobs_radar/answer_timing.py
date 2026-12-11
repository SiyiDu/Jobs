"""Per-request phase durations, carried by existing answer diagnostics only."""
from contextvars import ContextVar
from functools import partial
import logging
import sqlite3
import time

from .async_work import run_outside, run_read, run_write

CURRENT = ContextVar('answer_timings', default=None)
# The records a request collects while it works, written after its reply.
DEFERRED = ContextVar('answer_bookkeeping', default=None)
MAX_PENDING_JUDGMENTS = 64
logger = logging.getLogger(__name__)


def add(name, seconds):
    value = CURRENT.get()
    if value is not None:
        value[name] = value.get(name, 0) + seconds * 1000


async def database(function, *args, **kwargs):
    """What an answer reads. A read never waits for a writer."""
    started = time.monotonic()
    try:
        return await run_read(function, *args, **kwargs)
    finally:
        add('storageMs', time.monotonic()-started)


async def outside(function, *args, **kwargs):
    """Blocking work that may wait on an outside service before it answers."""
    return await run_outside(function, *args, **kwargs)


def after_reply(write):
    """A record of finished provider work. A request that collects its records
    writes it after replying; any other caller writes it now."""
    deferred = DEFERRED.get()
    if deferred is None:
        write()
    else:
        deferred.append(write)


async def replying(behind, function, *args, **kwargs):
    """Keep the judgment itself even when its optional cache is full."""
    writes = []
    token = DEFERRED.set(writes)
    try:
        return await run_outside(function, *args, **kwargs)
    finally:
        DEFERRED.reset(token)
        for write in writes:
            if behind.pending >= MAX_PENDING_JUDGMENTS:
                break
            behind.add(write)


async def bookkeeping(function, *args, **kwargs):
    """A busy database must not discard or delay answers the model already
    produced. Caches are optional: an answer task writes them after its result
    is available, a direct caller writes them at once, and a locked write is
    skipped."""
    deferred = DEFERRED.get()
    if deferred is not None:
        deferred.append(partial(function, *args, **kwargs))
        return None
    started = time.monotonic()
    try:
        return await run_write(function, *args, **kwargs)
    except sqlite3.OperationalError as error:
        logger.warning('answer_bookkeeping_skipped %s: %s', getattr(function, '__qualname__', 'write'), error)
        return None
    finally:
        add('storageMs', time.monotonic()-started)
