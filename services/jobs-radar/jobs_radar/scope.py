"""One discovery boundary for collection, the board, MCP and claims."""
import time

STREAM_IDS = (
    'simplify:newgrad', 'simplify:internship',
    'speedyapply:SWE:internship', 'speedyapply:SWE:newgrad',
    'speedyapply:AI:internship', 'speedyapply:AI:newgrad',
    'vanshb03:newgrad', 'vanshb03:internship',
)


def discovery_scope(now=None):
    """Approved repositories across all dates; optional query filters may narrow."""
    now = time.time() if now is None else now
    return ('s.stream IN (' + ','.join('?' for _ in STREAM_IDS) +
            ') AND (s.posted_at IS NULL OR s.posted_at<=?)', [*STREAM_IDS, now])


def source_health(c):
    sources = [dict(r) for r in c.execute("SELECT * FROM source_health ORDER BY stream") if r["stream"] in STREAM_IDS]
    known = {s["stream"] for s in sources}
    sources.extend({"stream": stream, "last_attempt": None, "last_success": None, "count": 0, "error": "not_collected", "run_id": None} for stream in STREAM_IDS if stream not in known)
    for s in sources:
        s["stale"] = not s["last_success"] or time.time() - s["last_success"] > 7200 or bool(s["error"])
    return sources
