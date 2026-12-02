"""Bounded blocking work; each operation owns its complete SQLite transaction."""
import asyncio
from functools import partial, wraps
from weakref import WeakKeyDictionary

from anyio import CapacityLimiter, to_thread

def _worker_pool(capacity):
    pools = WeakKeyDictionary()

    async def run(function, *args, **kwargs):
        loop = asyncio.get_running_loop()
        limiter = pools.get(loop)
        if limiter is None:
            limiter = pools[loop] = CapacityLimiter(capacity)
        return await to_thread.run_sync(partial(function, *args, **kwargs), limiter=limiter)

    return run


run_sync = _worker_pool(8)
# A burst of SQLite write waiters can occupy every ordinary worker. Bound
# Profile bootstrap reads separately so their authorization and SELECTs can run.
run_read = _worker_pool(2)


def worker(function):
    @wraps(function)
    async def dispatch(*args, **kwargs):
        return await run_sync(function, *args, **kwargs)
    return dispatch
