# Jobs service

Jobs collects postings, manages Profiles and records applications. The authenticated MCP endpoint is `https://jobs.siyidu.com/mcp`. Check the running tool list for available actions. Local code and a connected client's tool list may reflect different versions.

## Data and interfaces

[Collector configuration](config/collector.json) selects repositories and the current cohort. The two job kinds are `newgrad` and `internship`. [Simplify](jobs_radar/simplify_scope.py) and [vanshb03](jobs_radar/vansh_scope.py) use structured feeds. The latter has no source categories. SpeedyApply dates are approximate. Invalid snapshots retain earlier observations. Search has no default date or location restriction. Location is a substring filter. See [screening and ranking](SCREENING.md) and [board queries](docs/board-queries.md).

### Posting identity

[Shared matching rules](jobs_radar/job_match_rules.json) feed the service and extension. Keep privacy-safe URLs distinct from identity keys. Titles and source IDs select candidates for verification. Ambiguous postings stay separate. Cross-platform checks require a verified destination for a specific job.

Workday collection also reads public CXS metadata on tenant-scoped `*.wd*.myworkdayjobs.com` hosts. The same host, tenant and official `jobReqId` establish a shared identity only for fetched entries; suffixes are never removed speculatively. The collector checks up to 200 due URLs per run with four bounded concurrent reads, caches successful reads for seven days and retries failures after six hours. Feed-supplied `jobReqId` values cannot register identities. Shared `myworkdaysite.com` hosts retain conservative legacy matching pending a tenant-key migration.

Verified duplicates use one board entry with all source links. Reconciliation journals the previous source/index mappings and affected display state atomically in the existing audit table; it does not make a full database copy per merge. Original job IDs, applications and events are retained. Conflicting independent applications, owner resets, active undo and conflicting progress stay held. The extension receives the same verified identity group for existing duplicate-submission/removal guards. The administrator command `jobs-radar refresh-workday-identities --limit 200` runs the same bounded backfill immediately; run under the existing release/admin lock. Its summary distinguishes verified, unavailable, conflicting, merged and held entries. Public posting metadata never proves that an application was submitted.

### Application and Profile records

Read current application records through the service and preserve their event history. Retain separate evidence for attempts and official confirmations. Both leave the unsubmitted queue. Use versioned operations for corrections. See [application matching](jobs_radar/application_records.py) and [board queries](docs/board-queries.md).

[Profile schema](jobs_radar/profile.schema.json) drives validation and generated types. `get_profiles` excludes credentials and attachment bytes. [Answer decisions](ANSWER-DECISIONS.md) describe the shared [answer policy](jobs_radar/answer-policy.json). The service supplies the [application policy](config/operation-policy.md) at MCP initialization.

[The answer queue](jobs_radar/answer_jobs.py) limits concurrent batches with `JOBS_ANSWER_CONCURRENCY`. See that module for the default, queue bounds, timeouts and replay behavior. Provider limits apply independently. A batch limit does not cap the number of tabs.

## Authentication

- OAuth uses PKCE S256, resource-bound tokens, refresh rotation and revocation. Approve the exact client request, redirect and scopes. Tools enforce `jobs:read` and `applications:write`.
- Website sessions are separate. Match the browser code before running the server-only `jobs-radar approve-web <request_id>`. Production listens on loopback behind the Cloudflare Tunnel. Use `JOBS_TRUST_SESSION_PROXY=1` only with this trusted proxy configuration.
- Browser observation and control are optional. Match the current session, document and revision for commands. Diagnostics upload independently. The [event log](jobs_radar/event_log.py) defines retention. Keep unresolved cases, migration evidence and recovery points out of routine cache cleanup.

## Build, validate and release

Run in `services/jobs-radar/` with the Python version declared in [pyproject.toml](pyproject.toml).

```sh
python -m venv .venv
.venv/bin/python -m pip install -r requirements-lock.txt -e '.[dev]'
.venv/bin/python -m ruff check .
.venv/bin/python -m pytest tests -q -n auto
```

On Windows use `.venv/Scripts/python.exe`. Run the [website checks](web/README.md) with locked dependencies. Release from a committed tree using [release.sh](deploy/release.sh) from the repository root. The [release procedure](deploy/RELEASE.md) covers artifact verification, independent website releases, maintenance, rollback and retention.

## Backup and recovery

Database rotation excludes explicit migration snapshots. [Restore verification](deploy/verify_restore.py) checks integrity, table fingerprints and embedded attachments in isolation. [Restoration](deploy/restore_release.py) requires maintenance. Preserve writes made after the release and keep private originals, configuration and recovery archives separate from the public Git history.
