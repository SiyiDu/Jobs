# Jobs service

Jobs collects postings, manages Profiles and records applications. The authenticated MCP endpoint is `https://jobs.siyidu.com/mcp`. Check the running tool list for available actions. Local code and a connected client's tool list may reflect different versions.

## Data and interfaces

[Collector configuration](config/collector.json) selects repositories and the current cohort. The two job kinds are `newgrad` and `internship`. [Simplify](jobs_radar/simplify_scope.py) and [vanshb03](jobs_radar/vansh_scope.py) use structured feeds. The latter has no source categories. SpeedyApply dates are approximate. Invalid snapshots retain earlier observations. Search has no default date or location restriction. Location is a substring filter. See [screening and ranking](SCREENING.md) and [board queries](docs/board-queries.md).

### Posting identity

[Shared matching rules](jobs_radar/job_match_rules.json) feed the service and extension. Keep privacy-safe URLs distinct from identity keys. Titles and source IDs select candidates for verification. Ambiguous postings stay separate. Cross-platform checks require a verified destination for a specific job.

The collector indexes official links and public application routes once per batch. A shared number only queues a check. A scoped Greenhouse posting must identify the employer site and role, and any further detail redirect must stay on the same HTTPS board and repeat the exact posting number. Tenant-specific identifiers retain their provider and company scope. Jobvite career sites must independently publish the same company, subsidiary, job and requisition IDs.

A Phenom careers page can link to an existing Workday posting only when its employer domain, canonical detail path, single structured posting and explicit Workday application link agree. The exact application key must already carry the same tenant and official requisition in the CXS registry at commit. A regional landing page is never a posting. The reader can retry the original job path on the same host in the site's selected region.

If a verified employer board refuses a redirect check with HTTP 403, Greenhouse can still identify the board directory, posting number and full title. An exact detail path matching all three can warn about a previous submission for a unique owner. This read-only hint never registers a URL alias, authorizes removal or attributes a receipt. The check remains unavailable for merging and counts separately in the guarded total.

Workday checks require a matching host, tenant and official CXS `jobReqId` for each URL, including the tenant in shared `myworkdaysite.com` paths. A suffix can raise lookup priority but cannot prove a match. Unverified routes with another Workday or employer-board candidate get priority over unrelated URLs. New links come before retries within each group. A newly verified requisition can trigger its employer page check in the same collection, within the original public request limit. Checks start at the job reader’s six-second pace across tenants. After a rate limit they honor the requested delay and keep the slower pace for the batch, up to a minute between successful requests. The scheduled collector starts up to 200 due reads within two minutes while other providers run independently. Successes are cached for seven days and failures for six hours. Throttled and unvisited entries remain eligible for the next run.

Verified duplicates use one board entry with all source links. Reconciliation journals the previous source and index mappings and affected display state atomically in the existing audit table. Original job IDs, applications and events are retained. Separate complete submission histories stay independent. Conflicting application states, owner resets, active undo and conflicting progress stay held. The extension receives the same verified identity group for duplicate-submission and removal checks. Public posting metadata never proves an application was submitted.

Under the existing release and admin lock, run `jobs-radar refresh-posting-identities --limit 200` for all providers or `jobs-radar refresh-workday-identities --limit 200` for CXS only. An explicit list of existing public links (`--url` repeated, with optional `--force`) uses the same proof checks and pacing. A targeted refresh can wait for the whole selection. The summary separates verified, unavailable, conflicting, merged and held entries. Workday reports throttled requests in `limited` and includes their outstanding URLs in `remaining`.

### Application and Profile records

[Ledger storage](jobs_radar/application_storage.py) separates personal records from posting links. The applications view presents their joined state. See [posting, application and page identity](docs/application-boundaries.md). Retain separate evidence for attempts and official confirmations. Both leave the unsubmitted queue. Use versioned operations for corrections. See [application matching](jobs_radar/application_records.py) and [board queries](docs/board-queries.md).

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
