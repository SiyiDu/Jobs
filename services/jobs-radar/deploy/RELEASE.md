# Release an identified image

`release.sh` remains the only build/production release entrypoint.
Production never builds an image. Local builds never contact SSH.

See [private corpus replay](../../../extensions/speedyapply-local/source/REPRODUCTION.md#private-question-corpus) for separate authorized checks.

## Routine backend changes

Use a clean checkout descending from the current production RELEASE.
Keep the deployment host and identity in the private workspace environment.

    bash services/jobs-radar/deploy/release.sh --release-code tests/test_public_posting_identity.py

The command checks the exact commit, runs Ruff, startup and focused tests,
uploads one compressed archive and checks the live base again under the host
lock. Changed and same-name test modules run automatically. Supply additional
service-relative test paths for the affected behavior. Rebase on a stale base.
Only committed Python/JSON business changes with a compatible website,
storage and runtime qualify. Use full release for migrations, changed write
formats, dependency changes or incompatible behavior, even if a diff looks small.

The full image contains the runtime, bootstrap code and bundled website.
Code releases mount a versioned read-only directory at /code for the server,
collector and admin. RELEASE and the container label identify code. RUNTIME
and the image label identify the base. Running collectors keep their original
mount. Normal Compose startup opens an existing, version-checked database.
Initial installation and full-release probes run the initialization/migrations.
Ordinary switches and same-runtime rollbacks never restore data. A failed
compatible switch restores the previous code under maintenance. Check health,
website selection, code identity and relevant real behavior after deployment.
Use the existing --rollback entrypoint. Full builds retain complete regression
checks. The storage plan determines whether a migration rehearsal is needed.

## Independent website releases

The repository stays together. Website-only changes have their own immutable
artifact and atomic activation; they do not stop Docker, pause collectors, read
SQLite, create database backups, or run migrations. API, MCP and login routes
stay on the same domain. A complete service image still contains a matching
website baseline for bootstrap, recovery and backend changes.

On Windows, use Git for Windows and Node.js directly, without WSL or Docker:

```powershell
# Local tests and build only; prints the saved artifact directory.
.\services\jobs-radar\deploy\web.ps1 Build
# Check compatibility, test/build, publish and verify in one command.
.\services\jobs-radar\deploy\web.ps1 Release
# Publish a previously tested artifact without rebuilding.
.\services\jobs-radar\deploy\web.ps1 Release -Artifact <directory>
.\services\jobs-radar\deploy\web.ps1 Status
.\services\jobs-radar\deploy\web.ps1 Rollback
```

The wrapper dispatches through `release.sh`. Portable entrypoints are
`--build-web`, `--release-web [--artifact <directory>]`, `--web-status`, and
`--rollback-web`. SSH requires an explicit `JOBS_RADAR_HOST` from local deployment configuration.
`JOBS_RADAR_KEY` defaults to `~/.ssh/Siyi.pem`. Credentials never enter artifacts.

When the key is outside the default directory, set `JOBS_RADAR_KEY` to its
path from the local workspace instructions. Keep the deployment host and
identity outside the checkout.

Builds archive the exact committed service tree, install locked dependencies,
run website tests, build, and check the packaged entrypoints. The service tree
must be clean; use an isolated checkout for unrelated work in progress.
Generated files stay in `.qa/web-releases/`.

**One-time enablement:** publish one normal committed service release containing
these changes. That installs the frontend driver, creates `.web/releases/` and
mounts the store read-only into the service. Before this, `Release` fails its
read-only preflight with an enablement message; it never silently falls back to
a full deployment. Local `Build` works before enablement.

Every artifact records its source commit, file hashes and a conservative backend
fingerprint: runtime Python/JSON, configuration JSON, shared JS contracts, and
Python dependency/package declarations. Changes to any of these require a matching
full service release first. Pure `web/` edits can publish independently. The fence
rejects even compatible backend edits until that service is installed; it does
not infer compatibility from an unchanged protocol number. Generated Profile and
response contracts therefore match the running service.

The server accepts only complete bounded static archives with verified hashes.
Publication shares the full-release locks, installs an immutable directory,
atomically switches `state.json`, and verifies the live page, management page,
exact JS/CSS bytes and backend health. Failed verification restores the prior
pointer. The first independent release can roll back to the bundled website.
A normal service release preserves the active independent website. Under the
release locks, the staged driver compares shared build inputs and HTTP handlers
with the live service. Breaking API changes elsewhere must also change the API
revision in config/web-api.json (create it on the first such change). With an
unchanged contract it records compatibility for the exact website manifest and
target backend, including a compatible previous website for web rollback.
Neither the pointer nor published files move. The private probe checks the
selected version before downtime and the public service verifies asset hashes
after switching. New website uploads still require the full backend fingerprint.

If the contract differs, the release stops before downtime. For an intentional
joint upgrade, verify the image includes the desired website, get the current
ID with --web-status, then use
`release.sh release --artifact <directory> --replace-web <active-id>`
(before optional --careful). A stale ID fails. The candidate must actually
select its bundled baseline. Explicit service rollback retains the recorded
image's compatibility rules. Use --release-web for subsequent UI-only changes.

Page entries are not cached. Old versioned resources remain available, so an
already-open page cannot receive another version's JS/CSS. Bundles are retained;
these commands do not prune old versions or delete data. The public
`/.well-known/jobs-web-release` endpoint exposes only compatibility/version
metadata.

## GitHub Actions

Public pushes and pull requests run [credential-free checks](../../../.github/workflows/checks.yml).
**Trusted Jobs build** checks public main on an hourly schedule or on demand.
Each component compares its own last published revision against main using
[changed paths](build_scope.py). A failed component stays eligible on the
next run. Shared inputs select all affected components. Use **full** to
fill in missing packages for the current revision and check a clean
Windows setup and update. Existing candidates are immutable.

Each successful job gets a separate private Release tagged `jobs-<sha>-<component>`
with SHA256SUMS. A service image includes its website. A separate `web.tar`
allows a compatible website-only upgrade without Docker. The extension
job exports regular files to a temporary directory, validates the manifest
and referenced assets, and tests the ZIP. Local Chrome still uses live links.
Run focused extension tests separately. Keep the licensed input in a private
Release and match both npm lockfiles. Optional local corpus coverage remains separate.

**Manual Jobs release** runs only on a personal dispatch on private main.
Select the full current main SHA and component. Default `verify` validates
without switching. Select `activate` explicitly to release. A backend change
requires a service release first. The production environment is restricted
to main. Its dedicated SSH key is bound to [the gateway](deploy_gateway.py)
with forwarding and interactive shell disabled. Keep a reviewed gateway copy
outside the service tree. Update it separately when its protocol changes.
The gateway checks current main and the supplied archive, then uses
`release.sh` on the host. No builds, pushes or timers start activation.
Keep the previous image and rollback metadata until checks pass.

Only the trusted private build sets `JOBS_BUILD_ENGINE=github-hosted` on an
x86-64 Linux runner with a local Docker socket, two CPUs and at least 6 GiB.
For local recovery, download the matching private candidate to a new folder,
verify SHA256SUMS and use `release.sh release --artifact <directory>` from
the same commit. Do not transfer a personal SSH key to Actions.

## Local build

Run from macOS or WSL connected to this machine's Docker Desktop. On Mac,
install and start Docker Desktop; the entrypoint also discovers its bundled CLI
when `docker` is not on PATH. Assign at least 8 GiB of usable engine memory
(10 GiB in Desktop settings leaves room for VM overhead).

```text
bash services/jobs-radar/deploy/release.sh --build
```

The entrypoint requires a clean committed service tree. On Mac it checks the
`desktop-linux` context endpoint is `unix://$HOME/.docker/run/docker.sock`; on WSL,
the fixed `default` endpoint is `unix:///var/run/docker.sock`. The engine must
identify as Linux `docker-desktop`, with at least 8 GiB of usable memory.
Native Windows builds are blocked because Windows process-tree termination has
not been established; macOS and Linux CLI process groups have bounded deadlines/output.
Builder redirection environment variables are rejected. No user Docker context
or settings are changed: every run gets a private empty CLI config and a unique
context connected to the verified endpoint. Registry credentials, proxy config,
SSH credentials and secret mounts are not supplied to BuildKit.

Source enters the build context from a Git archive of the exact committed service tree.
The licensed website package under ignored `web/vendor/` is copied separately
only after its bytes match the SHA-512 integrity in that archive's npm lockfile.
It is not committed, and its integrity is recorded in the artifact manifest.
Missing, changed or linked packages stop the build before BuildKit starts.
The archive rejects private-data directories, environment/credential filenames,
database files and links, including accidental commits. This filename guard is
not a complete audit of source-file contents. Builds use an explicitly selected,
temporary BuildKit container with a verified 2 CPU / 4 GiB budget and no additional
swap. Both Intel and Apple Silicon hosts build `linux/amd64` for production.
The local build lock prevents parallel auxiliary tasks. Unresolved
earlier builder/container receipts block another run; absent listings never erase
pending creation receipts. Cleanup uses the full verified container ID and its
observed unique cache volume, retaining the receipt.

Output goes under the ignored workspace `.qa/releases/` directory. A completed
manifest records full commit, source archive SHA-256, full image ID and image
archive SHA-256. The image also carries full commit and source archive hash labels.
`--build` creates an artifact; it does not certify a real website flow or deploy it.

The one-time migration/recovery runners have been retired. The format check
(`migrate_release.py`, run read-only by the candidate image)
requires applications-v2, native-extension-submission-reporting-v1 and
diagnostics-v2-2026-09-26 completion markers and checks active Profiles. It only
reads. A populated legacy database must first pass the archived migration
release. Legacy repairs stay out of normal startup.

## Import and release

```text
bash services/jobs-radar/deploy/release.sh release --artifact <local-artifact-directory> [--careful]
```

### What the website sees

Full builds use the candidate image to check active Profiles, compare a fresh
schema with the live metadata and inspect migration receipts before downtime.

- `current` switches images without copying the database. A new image alone
  does not imply a data migration.
- `additive` runs the append-only registry in `jobs_radar/migrations.py` under
  one write transaction. Only independent empty tables compatible with the
  running and previous versions belong here. A matching pre-existing table
  gets a receipt without losing any rows. Additions survive code rollback.
- `board` prepares the new projection while the old site serves. The current
  queue records invalidations in a separate delta table. With writers paused,
  the release takes a recovery snapshot, replaces the derived rows and replays
  the delta in one transaction. Bump `board_index.VERSION` for changed
  derivations. The test fingerprint only prompts review. Structural changes to
  the projection or its triggers must use `--careful`.
- `guarded` rehearses the candidate on a checked SQLite backup before pausing
  writers, taking a fresh stopped snapshot and running the migration privately.
  Missing unregistered tables, columns, indexes or migration markers take this
  route. Use `--careful` for destructive changes, historical data rewrites or
  changed semantics that metadata cannot detect. Keep versioned migration
  receipts for data repairs. Legacy releases and rollbacks retain the trial
  comparison when the storage planner is unavailable.

All switches use the maintenance marker and verify the public routes. A failed
compatible activation restores the previous code without restoring the database.

The last output line names the path (`writers: kept` or `writers: paused`) and
how many seconds the website was paused.

Set `JOBS_RADAR_KEY` to the existing SSH private-key path if it differs from
`$HOME/.ssh/Siyi.pem`; `JOBS_RADAR_HOST` overrides the deployment host. Local SSH
transfers use a Python process-group deadline with streamed input/output, so Mac
does not require GNU `timeout`. Noninteractive SSH failures propagate unchanged.

The local artifact must still match the current exact committed source. Transfer
checks source/image archive hashes. Before Docker load, the importer requires a
single image with no repository tags, safe archive paths, configuration bytes
whose digest is the full image ID, and matching commit/source labels. This keeps
loading from changing an active release tag. Import holds the same host/live locks
as the switch driver and admin database gate; Docker load has bounded output and a
deadline. Post-load identity is checked again before assigning the commit tag.
Existing different images for that commit are rejected. Import starts no service,
build worker or smoke container. It does not change production runtime resources.

After a separate build has been verified and its exact image already exists on
the target host, release only its matching committed source:

```text
bash services/jobs-radar/deploy/release.sh release --image-id sha256:<64 hex characters>
```

The argument is the complete Docker image `.Id`, not a tag. The entrypoint
requires a clean committed service tree, resolves the release abbreviation to
the full current commit, then uses read-only image inspection to verify:

- The supplied immutable image ID exists and is returned unchanged.
- Its `release` label is the current commit abbreviation.
- `jobs-radar:<commit>` resolves to that exact image ID.

Mismatch stops before source upload, service pause or container creation. No
older candidate is accepted as the image for newer source. The transaction
driver rechecks the candidate identity under its locks before changing state.
Container source labels are an identity check, not a substitute for a reviewed
build origin and build validation.

Default invocation without an explicit artifact or image ID is blocked. There is
no production-build fallback.

## Compatible rollback

```text
bash services/jobs-radar/deploy/release.sh --rollback
```

Rollback uses the recorded previous release, not the current checkout's HEAD or
a new `--image-id`. Each completed release records the previous commit, source
archive path, full previous image ID and archive SHA-256. Rollback requires all
four to agree, including the archive's `RELEASE`, then checks data compatibility.
Post-release data is retained during a compatible rollback. A legacy two-line
record lacks the recorded identity proof and needs separate review; it is never
silently upgraded or accepted as a verified pair.

The public startup command is the boundary after which new writes may exist,
even when Compose returns an error or times out. After a data migration, a failure stops
the service and keeps the database and maintenance marker for review; it never
restores the pre-release snapshot. Before that boundary, failure can restore the
verified matching code and database. A different image for the currently active
commit is rejected before tags or data can change.

The transaction holds a fixed host release lock, followed by the existing
`$LIVE/.release.lock` shared with admin database operations. It retains both
through the snapshot, trial, switch and recovery. Helper/probe containers have
bounded resources and verified cleanup. These auxiliary budgets do not alter
the production service's normal Compose startup resources and do not establish
that the shared host has sufficient spare memory.

Every Docker daemon call in the switch driver has a deadline and an output
budget, including Compose and `exec`. A timed-out create without a confirmed
container ID remains pending in the durable cleanup ledger. An empty container
list cannot prove that the daemon will not finish that create later. Pending
receipts block another release and background writer resumption; later cleanup
retries the exact name and ownership label, then records the full verified ID.
Snapshot copies and digests, and recovery restores (which keep their row
fingerprints, integrity and attachment checks), have a 15-minute execution
deadline; other auxiliary jobs keep the 5-minute default. CPU and memory limits are unchanged.

## Extension and service order

A release that adds request fields or management documents ships the service
first, then the extension (`npm run build` in `extensions/speedyapply-local`
and a reload), before the person uses the new website controls. Until the
extension is reloaded, an older extension ignores what it does not know (it
still binds a job through `jobsKindProfiles`, the tag defaults' projection). The extension tolerates an older service, so a parallel
`npm run build` before the release, or `--rollback` after one, keeps filling:
answer requests drop to answer protocol 3 (a stale saved answer is asked anew),
and receipts are resent without their Profile snapshot
(`profile_version`, `resume_name`, `resume_sha256`).

What a compatible rollback does not keep: the older image rewrites an
application record from its own fields when it records a receipt or an owner
edit, so the record's `profileSnapshot` (the Profile version and resume a
submission used) is dropped for those records, and after the next upgrade a
later receipt's snapshot takes its place. Profile tags survive; kind bindings
the older 投递资料对应 card wrote become the tags' defaults at the next startup.

## Release retention

Guarded and board releases create database snapshots. Routine code releases create only
a code archive and versioned code directory. The daily backup job keeps three
scheduled backups and runs release retention under both locks. It checks
retained databases before retiring an older database. Activation never waits
for its own cleanup. Use the dry run below for capacity review.
A trial copy left by an interrupted release is never a recovery point; retention
always removes it.

Kept: the live release and its recorded rollback commit (stage, image tag and
code archive), the two newest pre-change database copies (each verified before
anything older is removed), the two newest code archives and per-run scratch
records, and any stage/import folder or its commit image modified within the
last hour (a concurrent release). Migration reports stay. Images are never
force-removed, so a tag used by any container remains. Website bundles,
scheduled backups and every name not written by the release scripts are only
listed under `unmanaged` for a separate decision.

```text
bash services/jobs-radar/deploy/release.sh --prune           # dry run, JSON plan
bash services/jobs-radar/deploy/release.sh --prune --apply   # committed rules only
```

The rules travel over stdin under the same host/live locks, so a disk too full
for the next release's capacity preflight can be recovered without first
installing a release. A failed capacity preflight points here.

## Lazy assets and release check receipts

Website bundles now enumerate their generated chunks, hash every file and pin
entry URLs to `/assets/<version>/board.js`. Relative lazy imports retain that
version after another website is activated or rolled back. The server accepts
older four-file/query-string bundles so existing website rollback records stay
usable. Archives reject unlisted members, duplicates, links and path traversal;
activation verifies every listed asset over HTTP before keeping the switch.

Full service builds first check an isolated archive of the exact commit, including
extension and repository-script fixtures consumed by the service tests. The
check stage installs locked Node dependencies only in that disposable directory,
runs Ruff, builds the website once and validates its packaged entrypoints.
Website tests and pytest then run concurrently. Pytest distributes slow cases
across idle workers. Docker packages the checked website directly.
Repeating a build on the same commit revalidates the exact artifact and test
inputs before reuse.

Across commits, local builds can reuse three test groups independently.
They verify the last completed local image and its receipt, then compare
tool versions and committed file fingerprints for website tests, release
entry/switch tests and remaining service tests. [Group inputs](release_checks.py)
exclude only known unrelated files. Shared inputs and unknown changes rerun
all groups. An unavailable baseline also runs all groups. The new receipt
records reused groups and their source commit. Hosted builds run all groups.
Use `JOBS_FULL_TESTS=1 bash services/jobs-radar/deploy/release.sh --build`
to force a new local build with all tests, even at the same commit.

Python uses `JOBS_BUILD_PYTHON`,
the existing service `.venv`, or the invoking Python in that order. From the
service directory, install `python -m pip install -r requirements-lock.txt -e '.[dev]'`
into that environment first; pytest and the pinned Ruff must already be available.
No private corpus or credentials enter the archive.
A missing optional corpus remains an explicit skipped test, not acceptance.

The manifest records the passing checks, exact test-input/archive hashes and
source commit. The image label `jobs.tests.sha256` binds the receipt to that image;
local verification and import validate it. Explicit `--image-id` releases require
this label and the full source commit. Failed checks produce no publishable
manifest or image. Existing recorded rollback images remain usable.

For local capacity review, run:

```sh
python3 services/jobs-radar/deploy/local_retention.py
```

This is an inventory only, with no deletion mode. Keep the current/previous
artifacts, unfinished builder receipts, worktree recovery archives and unresolved
bug evidence. Older build directories are review candidates only: establish
that no rollback or unresolved-case reference depends on them before removal.
Do not treat `.qa/` as a disposable cache. Server retention remains the separate
locked `release.sh --prune` workflow.

The compressed management-history storage contract is `zlib-sha256-v1`.
Forward readers still accept older plain JSON revisions. Once compressed
references have been written, rollback to an image that only understands plain
JSON is incompatible and the normal contract comparison must refuse it; do not
bypass that check. Retain the pre-upgrade backup for an explicitly planned
restore if such a downgrade is ever required.

## Owner login and MCP smoke check

From `services/jobs-radar`, run `.venv/bin/python deploy/smoke.py --browser` on
the computer with the signed-in Jobs browser. Open the printed loopback URL on
that computer and confirm the matching callback port and `jobs:read` scope.
The check uses the normal Google owner session and revokes the temporary
grant before exit. It requires no access to the production database.
Without `--browser` the command checks public health, Google login configuration,
OAuth discovery and rejection of unauthenticated requests only. Use
`--internal` on the server for those same checks over loopback.
