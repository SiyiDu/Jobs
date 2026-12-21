import argparse
import asyncio
import json
import os

from .store import Store


def posting_removals(path):
    """Read the database without opening the Store, whose startup may write."""
    import sqlite3
    from pathlib import Path
    from urllib.parse import quote
    from .job_details import POLICY
    from .posting_requirements import preview
    c = sqlite3.connect('file:' + quote(str(Path(path).resolve())) + '?mode=ro', uri=True)
    try:
        c.row_factory = sqlite3.Row
        c.execute('PRAGMA query_only=ON')
        return preview(c, POLICY)
    finally:
        c.close()


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description="Private Jobs administration")
    parser.add_argument("--db", default=os.environ.get("JOBS_DB", "data/jobs.sqlite"))
    commands = parser.add_subparsers(dest="command", required=True)
    collect = commands.add_parser("collect")
    collect.add_argument("--stream", action="append")
    screening = commands.add_parser('screen')
    screening.add_argument('--max-batches',type=int,default=20)
    replay = screening.add_mutually_exclusive_group()
    replay.add_argument('--replay-unread', action='store_true', help='After job-details, rescreen waiting roles without a current posting verdict')
    replay.add_argument('--backfill-company', action='store_true', help='Reevaluate existing unprocessed jobs')
    details=commands.add_parser('job-details')
    details.add_argument('--max-fetch',type=int,default=200)
    details.add_argument('--max-batches',type=int,default=20)
    commands.add_parser("status")
    commands.add_parser('posting-removals', help='List read-only what posting-based removal would delete now')
    h1b = commands.add_parser('h1b-fetch', help="Load fiscal years' H-1B petition approvals per employer from the "
                              'USCIS H-1B Employer Data Hub (about 100 MB each)')
    h1b.add_argument('years', nargs='+', type=int)
    commands.add_parser('rebuild-search-index')
    history = commands.add_parser('compact-management-history')
    history.add_argument('--limit', type=int, default=100)
    history.add_argument('--after', type=json.loads, help='next_cursor from the preceding batch')
    identities = commands.add_parser('refresh-workday-identities')
    identities.add_argument('--limit', type=int, default=200)
    postings = commands.add_parser('refresh-posting-identities')
    postings.add_argument('--limit', type=int, default=200)
    postings.add_argument('--url', action='append')
    postings.add_argument('--force', action='store_true', help='Retry the explicitly supplied URLs now')
    commands.add_parser("serve")
    backup = commands.add_parser("backup")
    backup.add_argument("destination")
    approve = commands.add_parser("approve-auth")
    approve.add_argument("request_id")
    commands.add_parser("pending-auth")
    web = commands.add_parser('approve-web')
    web.add_argument('request_id')
    tree = commands.add_parser('question-tree', help='Show, or turn on or off, two-round question recognition (off by default)')
    tree.add_argument('state', nargs='?', choices=['on', 'off'])
    replay_command = commands.add_parser('question-tree-replay', help='Judge a labelled question list from stdin with two-round '
                                         'recognition; prints metrics only and opens no database')
    replay_command.add_argument('--compare', action='store_true',
                                help='Compare both modes on an unlabelled question list instead of scoring labels')
    args = parser.parse_args()
    if args.command == 'question-tree-replay':
        import sys
        import httpx
        from .luna_provider import api_key
        from .question_tree_replay import compare, replay
        items = json.load(sys.stdin)
        with httpx.Client(timeout=120, trust_env=False, headers={'Authorization': 'Bearer ' + api_key()}) as client:
            print(json.dumps((compare if args.compare else replay)(items, client), ensure_ascii=False, indent=2))
        return
    from .maintenance import paused
    if args.command in {'collect', 'screen', 'job-details', 'h1b-fetch', 'refresh-workday-identities', 'refresh-posting-identities', 'rebuild-search-index', 'compact-management-history'} and paused():
        print(json.dumps({'status': 'release_maintenance'}))
        return
    if args.command == 'posting-removals':
        print(json.dumps(posting_removals(args.db), ensure_ascii=False, indent=2))
        return
    # Full-release probes and first installation own migrations. The regular
    # Compose services (including collector and admin) open an existing DB.
    ready = os.environ.get('JOBS_DATABASE_MODE') == 'ready'
    store = Store(args.db, ready=ready)
    if not ready and os.name != "nt":
        os.chmod(args.db, 0o600)
    if args.command in {'refresh-workday-identities', 'refresh-posting-identities'}:
        import httpx
        from .workday_identity import refresh
        async def refresh_identities():
            async with httpx.AsyncClient(follow_redirects=False, trust_env=False,
                                         headers={'User-Agent': 'Jobs/0.1'}) as client:
                if args.command == 'refresh-workday-identities':
                    return await refresh(store, client, limit=args.limit, budget=None)
                from .identity import refresh_postings
                options = dict(limit=args.limit, urls=args.url, force=args.force)
                return await refresh_postings(store, client, **options)
        print(json.dumps(asyncio.run(refresh_identities())))
    elif args.command == "collect":
        from .sources import collect
        rows = asyncio.run(collect(store, args.stream))
        if os.environ.get('JOBS_SCREENING_ENABLED')=='1':
            from .luna_provider import failure_summary
            from .luna_screening import run
            try:
                print(json.dumps(run(store)),flush=True)
            except Exception as exc:
                print(json.dumps(failure_summary(exc)),flush=True)
                raise SystemExit(1)
            from .job_details import failure as details_failure, run as read_details
            try:
                print(json.dumps(read_details(store)),flush=True)
            except Exception as exc:
                # Ranking falls back to titles; collection itself succeeded.
                print(json.dumps(details_failure(exc)),flush=True)
        raise SystemExit(0 if all(r["ok"] for r in rows) else 1)
    elif args.command == 'screen':
        from .luna_provider import failure_summary
        from .luna_screening import run
        try:
            if args.replay_unread:
                from .job_details import POLICY
                from .screening import replay_unread
                with store.connect(True) as c:
                    print(json.dumps({'queued_unread': replay_unread(c, POLICY)}), flush=True)
            print(json.dumps(run(store,max_batches=args.max_batches,backfill_company=args.backfill_company)),flush=True)
        except Exception as exc:
            print(json.dumps(failure_summary(exc)),flush=True)
            raise SystemExit(1)
    elif args.command == 'job-details':
        from .job_details import failure as details_failure, run as read_details
        try:
            print(json.dumps(read_details(store,max_fetch=args.max_fetch,max_batches=args.max_batches)),flush=True)
        except Exception as exc:
            print(json.dumps(details_failure(exc)),flush=True)
            raise SystemExit(1)
    elif args.command == 'h1b-fetch':
        import httpx
        from .h1b_records import fetch
        with httpx.Client(trust_env=False, follow_redirects=False, headers={'User-Agent': 'Jobs/0.1'}) as client:
            print(json.dumps({str(year): fetch(store, client, year) for year in args.years}))
    elif args.command == 'rebuild-search-index':
        print(json.dumps(store.rebuild_search_index()))
    elif args.command == 'compact-management-history':
        from .management import Management
        print(json.dumps(Management(store).compact_history(args.limit,args.after)))
    elif args.command == 'question-tree':
        from . import question_tree
        if args.state: question_tree.set_enabled(store, args.state == 'on')
        print(json.dumps({'questionTree': 'on' if question_tree.enabled(store) else 'off'}))
    elif args.command == "status":
        print(json.dumps({**store.health(), **store.progress()}, ensure_ascii=False, indent=2))
    elif args.command == "backup":
        print(store.backup(args.destination))
    elif args.command in {"approve-auth", "pending-auth"}:
        from .auth import OwnerOAuth
        auth = OwnerOAuth(store, os.environ.get("JOBS_ORIGIN", "https://jobs.siyidu.com"))
        print(json.dumps(auth.approve(args.request_id) if args.command == "approve-auth" else auth.pending(), ensure_ascii=False))
    elif args.command == 'approve-web':
        from .web import WebAccess
        print(json.dumps(WebAccess(store,os.environ.get('JOBS_ORIGIN','https://jobs.siyidu.com')).approve(args.request_id)))
    else:
        from .server import create_server
        import uvicorn
        if not ready:
            from .screening_progress import ScreeningProgress
            ScreeningProgress(store)
        store.starting = ready
        server = create_server(store)
        store.starting = False
        uvicorn.run(server.streamable_http_app(), host=os.environ.get("JOBS_HOST", "127.0.0.1"), port=int(os.environ.get("JOBS_PORT", "8796")),
                    access_log=False, log_level="warning", proxy_headers=False)


if __name__ == "__main__":
    main()
