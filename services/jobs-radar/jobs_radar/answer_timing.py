"""Per-request phase durations, carried by existing answer diagnostics only, and the
token counts of each provider call, kept in the service's own record."""
from contextlib import contextmanager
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
# The provider calls a request made, with what each one read and wrote.
TOKENS = ContextVar('answer_tokens', default=None)
logger = logging.getLogger(__name__)


def add(name, seconds):
    value = CURRENT.get()
    if value is not None:
        value[name] = value.get(name, 0) + seconds * 1000


def spent(call, model, usage):
    """Record a provider call's token counts. Only the counts are kept: input, the part of
    it read from or written to the provider's cache, output, and the reasoning within it."""
    calls = TOKENS.get()
    if calls is None or not isinstance(usage, dict):
        return
    def part(name):
        return usage[name] if isinstance(usage.get(name), dict) else {}
    counts = {'input': usage.get('input_tokens'), 'cached': part('input_tokens_details').get('cached_tokens'),
              'cacheWrite': part('input_tokens_details').get('cache_write_tokens'), 'output': usage.get('output_tokens'),
              'reasoning': part('output_tokens_details').get('reasoning_tokens')}
    calls.append({'call': call, 'model': model,
                  **{name: value for name, value in counts.items() if type(value) is int and value >= 0}})


@contextmanager
def measure(phase):
    started = time.monotonic()
    try:
        yield
    finally:
        add(phase, time.monotonic() - started)


def answer_durations(timings, started, queued_ms):
    elapsed = (time.monotonic() - started) * 1000
    queued = elapsed if queued_ms is None else queued_ms
    values = dict(timings, queueMs=queued, processingMs=elapsed-queued)
    return {name: min(86_400_000, max(0, round(value))) for name, value in values.items()}


async def database(function, *args, **kwargs):
    """What an answer reads. A read never waits for a writer."""
    with measure('storageMs'):
        return await run_read(function, *args, **kwargs)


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
    try:
        with measure('storageMs'):
            return await run_write(function, *args, **kwargs)
    except sqlite3.OperationalError as error:
        logger.warning('answer_bookkeeping_skipped %s: %s', getattr(function, '__qualname__', 'write'), error)
        return None
