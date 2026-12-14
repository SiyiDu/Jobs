# Jobs

Private job collection, Profiles, application records and supervised browser integration. The authenticated MCP endpoint is `https://jobs.siyidu.com/mcp`. This document describes current source, not the running release. Use the [release contract](deploy/RELEASE.md) for deployment and verification; dated evidence is retained in [the deployment archive](docs/archive/deployment-2026-10-02.md).

The product name is Jobs (styled `jobs` in the website and extension). Existing `jobs-radar` / `jobs_radar` paths, package and service identifiers, and `radar-*` browser storage keys remain compatibility identifiers.

## Data and interfaces

The six approved Simplify, SpeedyApply and vanshb03 repositories provide eight streams. [Collector configuration](config/collector.json) owns the cohort and repository templates. Simplify reads structured JSON only; [simplify_scope.py](jobs_radar/simplify_scope.py) owns the Software, Quant, AI/ML/Data, cohort and age boundaries. Its generated README is not a collection gate. vanshb03 also reads its `listings.json`; it publishes no categories, so [vansh_scope.py](jobs_radar/vansh_scope.py) applies only Simplify's age windows and summer season, and initial screening judges each collected title like any other source's role. Its `go.vansh.nyc` links are resolved once (HEAD, cached by link) to the target URL so postings dedupe with the other sources; an unresolved link waits for the next run. Failed or invalid snapshots preserve prior data. SpeedyApply dates remain approximate. The two pools are `newgrad` and `internship`; history has no default rolling date cutoff. Source metadata is not independent proof of eligibility. Location matching is a substring filter. Provenance and source freshness remain visible.

[Job matching rules](jobs_radar/job_match_rules.json) define posting identity for the service and generated extension rules. Privacy-safe URLs are separate from identity. Similar titles alone do not merge jobs. Migration stops for unexplained identity conflicts; evidence-based splits retain original history on its identified posting and hold ambiguous screening for review.

The collector indexes official links and public application routes once per batch. A shared number only queues a check. A scoped Greenhouse posting must identify the employer site and role, and any further detail redirect must stay on the same HTTPS board and repeat the exact posting number. Tenant-specific identifiers retain their provider and company scope. Jobvite career sites must independently publish the same company, subsidiary, job and requisition IDs.

A Phenom careers page can link to an existing Workday posting only when its employer domain, canonical detail path, single structured posting and explicit Workday application link agree. The exact application key must already carry the same tenant and official requisition in the CXS registry at commit. A regional landing page is never a posting. The reader can retry the original job path on the same host in the site's selected region.

If a verified employer board refuses a redirect check with HTTP 403, Greenhouse can still identify the board directory, posting number and full title. An exact detail path matching all three can warn about a previous submission for a unique owner. This read-only hint never registers a URL alias, authorizes removal or attributes a receipt. The check remains unavailable for merging and counts separately in the guarded total.

Workday checks require a matching host, tenant and official CXS `jobReqId` for each URL, including the tenant in shared `myworkdaysite.com` paths. A suffix can raise lookup priority but cannot prove a match. Unverified routes with another Workday or employer-board candidate get priority over unrelated URLs. New links come before retries within each group. A newly verified requisition can trigger its employer page check in the same collection, within the original public request limit. Checks start at the job reader’s six-second pace across tenants. After a rate limit they honor the requested delay and keep the slower pace for the batch, up to a minute between successful requests. The scheduled collector starts up to 200 due reads within two minutes while other providers run independently. Successes are cached for seven days and failures for six hours. Throttled and unvisited entries remain eligible for the next run.

Verified duplicates use one board entry with all source links. Reconciliation journals the previous source and index mappings and affected display state atomically in the existing audit table. Original job IDs, applications and events are retained. Separate complete submission histories stay independent. Conflicting application states, owner resets, active undo and conflicting progress stay held. The extension receives the same verified identity group for duplicate-submission and removal checks. Public posting metadata never proves an application was submitted.

Under the existing release and admin lock, run `jobs-radar refresh-posting-identities --limit 200` for all providers or `jobs-radar refresh-workday-identities --limit 200` for CXS only. An explicit list of existing public links (`--url` repeated, with optional `--force`) uses the same proof checks and pacing. A targeted refresh can wait for the whole selection. The summary separates verified, unavailable, conflicting, merged and held entries. Workday reports throttled requests in `limited` and includes their outstanding URLs in `remaining`.

Cross-platform collection checks known employer and employment-kind groups for official permanent redirects between specific Ashby, Lever and Greenhouse job pages. It verifies the destination before committing the source snapshot. Separately reviewed pairs of live official pages enter the same identity registry and reconciliation path. Titles and source-supplied IDs only identify candidates for checking. An inconclusive check leaves the posting separate.

`applications` and `application_events` are the authoritative model. Website edits and extension receipts use typed, per-record operations. Executed attempts and official confirmations both leave the unsubmitted queue, with distinct evidence and counts. Failed or uncertain submissions stay held. The plugin owns normal application records; agent operation rules are in [AGENTS.md](../../AGENTS.md).

Profiles use [one JSON Schema](jobs_radar/profile.schema.json), generated types/validation, versioned server storage and REST routes. `get_profiles` provides read-only facts without credentials or attachment bytes. Rules and asynchronous AI jobs share [the answer policy](jobs_radar/answer-policy.json); screening uses [the screening policy](jobs_radar/screening-policy.json).

MCP discovery is authoritative. Tools cover job search/status, application reads and evidence-based corrections, recruiting progress, screening, Profile facts and diagnostics. Optional browser tools expose content-free inventory, requested snapshots and commands guarded by document/version checks. There is no agent job-claim or lease workflow. Protocol 2 is required for mutating extension and website requests; old clients receive an upgrade error.

Redacted diagnostics upload independently from remote observation. Ordinary history has a 30-day retention and 2,000-run capacity; unresolved cases remain pinned until verified resolution. Migration evidence and recovery points are outside ordinary cleanup.

## Answer throughput

Answer requests run concurrently with `JOBS_ANSWER_CONCURRENCY` (positive integer,
default `16`). Extra requests wait in the existing background queue; this setting
does not cap open application tabs. Jobs imposes no hourly answer quota on
answering or the task queue. Provider rate and spend limits still apply.
The 480-second queue wait, 120-second generation timeout and request-ID replay
protection remain in force. Raising concurrency increases peak load; it is not a
verified real-ATS throughput guarantee.

## Authentication

OAuth supports dynamic client registration, authorization code with PKCE S256, resource-bound tokens, refresh rotation and revocation. Tools independently enforce `jobs:read` and `applications:write`. New clients require approval of the exact pending request, redirect and scopes. Never print credentials or tokens or place them in source, Profiles or diagnostics.

The private website uses its own approved session. Approve a browser request using the server-only `jobs-radar approve-web <request_id>` command after matching the code from the owner's browser; MCP tools cannot grant browser access. Production binds to `127.0.0.1:8796` behind the existing Cloudflare Tunnel. Public health and discovery expose no owner records. New browser requests are limited per client for 15 minutes; existing sessions are unaffected. Only this loopback-only deployment enables `JOBS_TRUST_SESSION_PROXY=1` to read Cloudflare's [visitor IP header](https://developers.cloudflare.com/fundamentals/reference/http-headers/). Other deployments ignore forwarded headers.

## Build, validate and release

```sh
python -m venv .venv
.venv/bin/pip install -r requirements-lock.txt -e '.[dev]'
.venv/bin/python -m ruff check .
.venv/bin/python -m pytest tests -q -n auto
cd web
npm ci
npm test
npm run build
```

The `dev` extra also pins pytest-xdist; release checks run the service tests on all local cores. Ruff is pinned in the `dev` extra and checks unused imports/locals (`F401`/`F841`) across runtime code, deployment helpers and tests. Intentional compatibility exports and imported pytest fixtures are explicit aliases; registered validators remain in place. The release receipt requires this check before tests.

On Windows use `.venv/Scripts/python.exe` and a workspace-local pytest `--basetemp` when the system temporary directory is restricted. Production installs only `requirements-lock.txt`; the `dev` extra adds the pinned checkers. Linux process/resource tests need a separate bounded Linux environment, and an environment skip is not a pass. Docker compiles the service and website from the same committed tree. Static output is generated from `web/`, not reused from the running host. Plugin builds are a separate artifact whose loaded version must be verified.

Use only committed [release.sh](deploy/release.sh): `--build` builds exact archived source on the fixed local macOS or WSL Docker Desktop engine, and `release --artifact <directory>` verifies and imports that artifact before switching production. `release --image-id sha256:<64 hex>` accepts an already verified image of the exact commit; `--rollback` uses a compatible recorded image/archive pair. Production build, import-smoke and rehearsal paths are disabled. See [the release contract](deploy/RELEASE.md). Do not copy individual service files to production. The driver pauses writers, verifies database/attachment backup, previews migration, applies it transactionally and checks the matching website. Startup probes have no network or published ports. Failures before public startup can restore matching code/data; once public startup is issued, failures stop the service and preserve possible new writes for review.

Website-only changes have an independent release path in the same repository:
on Windows run `./services/jobs-radar/deploy/web.ps1 Build` from the repository
root, then `Release -Artifact <directory>` to publish that tested artifact.
`Status` reads the running version and `Rollback` restores the previous website.
After one full service release enables this path, frontend releases do not
rebuild Docker, restart the backend or touch the database. See
[independent website releases](deploy/RELEASE.md#independent-website-releases)
for compatibility and recovery behavior.

## Backup and recovery

Database backups stay on the existing server under its current rotation policy. Each release takes its own snapshot outside that rotation while the website keeps running (`deploy/release_snapshot.py`, with an integrity check); see [what the website sees](deploy/RELEASE.md#what-the-website-sees). `deploy/restore_release.py` requires a maintenance boundary and checks integrity, every table fingerprint and embedded attachments before and after restoring. Never overwrite an active SQLite database or discard post-release writes to restore an old image.

Workspace originals and complete Git history require a separately verified, credential-free controlled backup before personal-data cleanup. Database backup does not cover originals not yet stored on the server. The GitHub code repository is public; check all pushed history for personal data and secrets. Local extension packages contain no pairing credentials; pairing is stored in the existing browser installation.
