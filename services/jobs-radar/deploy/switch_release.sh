#!/bin/bash
# Server-side transaction. Called only by release.sh with committed source.
#
# Inspect storage versions before switching. Only incompatible releases
# rehearse historical migrations. A board rebuild runs while the old UI serves.
set -Eeuo pipefail
umask 077
step_time() { echo "Release $1 ${SECONDS}s" >&2; SECONDS=0; }
REQUEST=$1
LIVE=$2
STAGE=$3
ARCHIVE=$4
EXPECTED_IMAGE_ID=${5:-}
# 'careful' pauses writers and takes the stopped snapshot even for unchanged data.
FORCE_PAUSE=${6:-}
REPLACE_WEB=
if [[ "$FORCE_PAUSE" =~ ^replace-web=([a-f0-9]{32})$ ]]; then
  REPLACE_WEB=${BASH_REMATCH[1]}
  FORCE_PAUSE=${7:-}
fi
CODE_BASE=
FAST=0
if [[ "$FORCE_PAUSE" =~ ^code=([a-f0-9]{12}):([a-f0-9]{40})$ ]]; then
  CODE_BASE=${BASH_REMATCH[1]}
  CODE_COMMIT=${BASH_REMATCH[2]}
  FORCE_PAUSE=
  FAST=1
fi
EXPECTED_WEB=
IMAGE_PREFIX=${JOBS_RELEASE_IMAGE_PREFIX:-jobs-radar}
PROJECT=${JOBS_RELEASE_COMPOSE_PROJECT:-jobs-radar}
VERIFY_MODE=${JOBS_RELEASE_VERIFY_MODE:-host}
MANAGE_TIMERS=${JOBS_RELEASE_MANAGE_TIMERS:-1}
REHEARSAL_ROOT=${JOBS_RELEASE_REHEARSAL_ROOT:-}
DRIVER_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# A timeout inside urllib does not bound a stalled Docker daemon/CLI. Route
# every daemon call (including Compose and exec) through the bounded wrapper.
docker() {
  local deadline=30
  case "${1:-}" in compose) deadline=180;; exec) deadline=90;; esac
  python3 "$DRIVER_DIR/release_helpers.py" docker-command --timeout "$deadline" -- "$@"
}
# BSD realpath has no -e. Check existence first so missing or dangling paths
# still fail closed before resolving the isolated rehearsal namespace.
existing_path() { [ -e "$1" ] && realpath "$1"; }
if [ "$IMAGE_PREFIX:$PROJECT:$VERIFY_MODE:$MANAGE_TIMERS" != jobs-radar:jobs-radar:host:1 ] || [ -n "$REHEARSAL_ROOT" ]; then
  # No override may silently target production or its shared image tags. The
  # root suffix binds every writable path, Compose project and image namespace.
  ROOT=$(existing_path "$REHEARSAL_ROOT")
  [[ "$ROOT" =~ /jobs-radar-stage/rehearsal-([a-f0-9]{12,32})$ ]] || { echo 'Invalid isolated rehearsal root' >&2; exit 2; }
  NAMESPACE=jobs-radar-rehearsal-${BASH_REMATCH[1]}
  [ "$IMAGE_PREFIX:$PROJECT:$VERIFY_MODE:$MANAGE_TIMERS" = "$NAMESPACE:$NAMESPACE:container:0" ] || { echo 'Incomplete rehearsal isolation' >&2; exit 2; }
  [ "$(existing_path "$LIVE")" = "$ROOT/live" ] && [ "$(existing_path "$ARCHIVE")" = "$ROOT/archive" ] || exit 2
  [[ "$(existing_path "$STAGE")" = "$ROOT"/stages/* ]] || exit 2
  [ "$(existing_path "${COMPOSE_FILE:-}")" = "$ROOT/compose.yaml" ] || exit 2
  export COMPOSE_PROJECT_NAME=$PROJECT
  # The isolated Compose file must not mount live data/secrets or publish ports.
  docker compose --project-directory "$LIVE" config --format json | python3 -c '
import json,sys
from pathlib import Path
root=Path(sys.argv[1]).resolve(); namespace=sys.argv[2]; config=json.load(sys.stdin)
assert config.get("name")==namespace and set(config["services"])=={"mcp"}, "Unexpected Compose project/services"
service=config["services"]["mcp"]
assert service["image"]==namespace+":0.1.0" and service.get("network_mode")=="none", "Unexpected image/network"
assert not service.get("ports") and not service.get("secrets") and not service.get("configs"), "Rehearsal exposes external resources"
volumes=service.get("volumes",[])
assert len(volumes)==1 and volumes[0].get("type")=="bind" and Path(volumes[0]["source"]).resolve()==root/"live/data" and volumes[0]["target"]=="/data", "Rehearsal mount escapes its data directory"
assert not service.get("privileged") and not service.get("devices") and not service.get("pid") and not service.get("ipc"), "Unexpected host access"
' "$REHEARSAL_ROOT" "$NAMESPACE" || exit 2
else
  [ -z "${COMPOSE_FILE:-}" ] && [ -z "${COMPOSE_PROJECT_NAME:-}" ] || { echo 'Production Compose overrides require review' >&2; exit 2; }
fi
[ -z "$FORCE_PAUSE" ] || [ "$FORCE_PAUSE" = careful ] || { echo 'Unknown release option' >&2; exit 2; }
cd "$LIVE"
# One auxiliary release transaction per host, across rehearsal namespaces.
# Keep the existing live-data lock as the shared admin/release exclusion gate.
HOST_ROOT=$(dirname "$LIVE")
if [ -n "$REHEARSAL_ROOT" ]; then HOST_ROOT=$(dirname "$(dirname "$REHEARSAL_ROOT")"); fi
exec 8>"$HOST_ROOT/.jobs-radar-release-host.lock"
if [ "$FAST" = 1 ]; then flock -w 90 8; else flock -n 8; fi || { echo 'Another host release/helper transaction is active' >&2; exit 1; }
exec 9>"$LIVE/.release.lock"
flock -n 9 || { echo 'Another release is active' >&2; exit 1; }
# Kept outside code snapshots and database backups; mounted read-only by mcp.
[ ! -L "$LIVE/.web" ] && [ ! -L "$LIVE/.web/releases" ] || { echo 'Website storage must not be a symlink' >&2; exit 1; }
mkdir -p "$LIVE/.web/releases"
chmod 755 "$LIVE/.web" "$LIVE/.web/releases"
HELPER_STATE=${REHEARSAL_ROOT:-$LIVE/.release}/containers
helper_cli() { python3 "$DRIVER_DIR/release_helpers.py" --state "$HELPER_STATE" --namespace "$PROJECT" "$@"; }
# Unresolved creates from an interrupted transaction block another transaction.
helper_cli cleanup

CURRENT=$(docker image inspect "$IMAGE_PREFIX:0.1.0" --format '{{index .Config.Labels "release"}}')
CURRENT_IMAGE_ID=$(docker image inspect "$IMAGE_PREFIX:0.1.0" --format '{{.Id}}')
PREVIOUS_IMAGE=$(docker image inspect "$IMAGE_PREFIX:previous" --format '{{.Id}}' 2>/dev/null || true)
[[ "$CURRENT" =~ ^[a-f0-9]{12,40}$ ]] || { echo 'Current image has no verified release identity' >&2; exit 1; }
[ -f RUNTIME ] || [ "$(cat RELEASE)" = "$CURRENT" ] || { echo 'Live code does not match the running image; inspect before releasing.' >&2; exit 1; }
CURRENT_RUNTIME=$CURRENT
if [ -f RUNTIME ]; then
  [ "$(cat RUNTIME)" = "$CURRENT_RUNTIME" ] && [ -f compose.override.yaml ] || exit 1
  CURRENT=$(cat RELEASE)
  [[ "$CURRENT" =~ ^[a-f0-9]{12}$ ]] || exit 1
  [ "$(docker inspect -f '{{index .Config.Labels "release"}}' "$PROJECT-mcp-1")" = "$CURRENT" ] || exit 1
fi
MODE=release
TARGET=$REQUEST
TARGET_RUNTIME=$TARGET
if [ "$FAST" = 1 ]; then
  [ -z "$REHEARSAL_ROOT" ] && [ "$CURRENT" = "$CODE_BASE" ] || { echo 'Production changed. Rebase before retrying.' >&2; exit 1; }
  [ "$(docker inspect -f '{{.Image}}' "$PROJECT-mcp-1")" = "$CURRENT_IMAGE_ID" ] || exit 1
  grep -q 'JOBS_DATABASE_MODE: ready' compose.yaml || { echo 'Install a full runtime first' >&2; exit 1; }
  TARGET_RUNTIME=$CURRENT_RUNTIME
  EXPECTED_IMAGE_ID=$CURRENT_IMAGE_ID
  python3 "$DRIVER_DIR/code_release.py" mount "$STAGE" "$TARGET" "$TARGET_RUNTIME" "$CODE_COMMIT"
  docker compose -f "$STAGE/compose.yaml" -f "$STAGE/compose.override.yaml" config --quiet
fi
HELPER=$IMAGE_PREFIX:$TARGET_RUNTIME
HELPER_ID=$EXPECTED_IMAGE_ID
if [ "$REQUEST" = --rollback ]; then
  MODE=rollback
  [ -f .rollback-target ] || { echo 'No verified rollback target is recorded' >&2; exit 1; }
  ROLLBACK=()
  while IFS= read -r rollback_line || [ -n "$rollback_line" ]; do
    ROLLBACK+=("$rollback_line")
  done < .rollback-target
  [ "${#ROLLBACK[@]}" = 4 ] || { echo 'Rollback metadata lacks recorded image/archive digests; review the legacy record before recovery.' >&2; exit 1; }
  TARGET=${ROLLBACK[0]}
  TARGET_CODE=${ROLLBACK[1]}
  EXPECTED_IMAGE_ID=${ROLLBACK[2]}
  CODE_DIGEST=${ROLLBACK[3]}
  [[ "$TARGET" =~ ^[a-f0-9]{12,40}$ && "$TARGET_CODE" = "$ARCHIVE"/code-*.tgz && -f "$TARGET_CODE" ]] || exit 1
  TARGET_RUNTIME=$(docker image inspect "$IMAGE_PREFIX:previous" --format '{{index .Config.Labels "release"}}')
  [[ "$EXPECTED_IMAGE_ID" =~ ^sha256:[a-f0-9]{64}$ && "$CODE_DIGEST" =~ ^[a-f0-9]{64}$ ]] || exit 1
  [ "$PREVIOUS_IMAGE" = "$EXPECTED_IMAGE_ID" ] || { echo 'Recorded rollback image changed' >&2; exit 1; }
  [ "$(sha256sum < "$TARGET_CODE" | awk '{print $1}')" = "$CODE_DIGEST" ] || { echo 'Recorded rollback archive changed' >&2; exit 1; }
  [ "$(tar -xOf "$TARGET_CODE" ./RELEASE)" = "$TARGET" ] || { echo 'Rollback archive belongs to another commit' >&2; exit 1; }
  if [ "$TARGET_RUNTIME" != "$TARGET" ]; then
    [ "$(tar -xOf "$TARGET_CODE" ./RUNTIME)" = "$TARGET_RUNTIME" ] || exit 1
    [ -d "$(dirname "$STAGE")/code-$TARGET" ] || exit 1
  fi
  if [ "$EXPECTED_IMAGE_ID" = "$CURRENT_IMAGE_ID" ] && { [ -f RUNTIME ] || [ "$TARGET_RUNTIME" != "$TARGET" ]; }; then
    FAST=1
  fi
  schema() { helper_cli run --image "$1" --image-id "$2" -- -c 'import importlib.util,json; s=importlib.util.find_spec("jobs_radar.release_compatibility"); print(json.dumps(__import__("jobs_radar.release_compatibility",fromlist=["data_contract"]).data_contract(),sort_keys=True) if s else "pre-contract")'; }
  [ "$(schema "$IMAGE_PREFIX:0.1.0" "$CURRENT_IMAGE_ID")" = "$(schema "$IMAGE_PREFIX:previous" "$PREVIOUS_IMAGE")" ] || {
    echo 'The previous image cannot read this database. Restore/replay must be rehearsed separately; no live image or data changed.' >&2
    exit 1
  }
  HELPER=$IMAGE_PREFIX:$CURRENT_RUNTIME
  HELPER_ID=$CURRENT_IMAGE_ID
fi
[[ "$TARGET" =~ ^[a-f0-9]{12,40}$ ]] || exit 1
[[ "$EXPECTED_IMAGE_ID" =~ ^sha256:[a-f0-9]{64}$ ]] || { echo 'An explicit immutable candidate image ID is required' >&2; exit 1; }
[ "$(docker image inspect "$IMAGE_PREFIX:$TARGET_RUNTIME" --format '{{.Id}}')" = "$EXPECTED_IMAGE_ID" ] || { echo 'Candidate image tag changed after preflight' >&2; exit 1; }
[ "$(docker image inspect "$IMAGE_PREFIX:$TARGET_RUNTIME" --format '{{index .Config.Labels "release"}}')" = "$TARGET_RUNTIME" ] || { echo 'Candidate image commit mismatch' >&2; exit 1; }
if [ "$TARGET" = "$CURRENT" ] && [ "$EXPECTED_IMAGE_ID" != "$CURRENT_IMAGE_ID" ]; then
  echo 'The same commit already identifies a different image; refused immutable release identity change.' >&2
  exit 1
fi
docker tag "$CURRENT_IMAGE_ID" "$IMAGE_PREFIX:$CURRENT_RUNTIME"


helper() { helper_cli run --image "$HELPER" --image-id "$HELPER_ID" --memory 768 --mount "$LIVE/data:/data" -- "$@"; }
# Fail before taking any copy or pausing anything. Execute the current driver's
# stdlib-only check even when rollback uses an older image.
[ "$FAST" = 1 ] || helper_cli run --image "$HELPER" --image-id "$HELPER_ID" --memory 768 --mount "$LIVE/data:/data:ro" -- -c "$(cat "$DRIVER_DIR/../jobs_radar/capacity.py")" /data/jobs.sqlite /data/migrations
# Copies and digests run this driver's stdlib-only tool, whatever the image.
snapshot_tool() { helper_cli run --image "$HELPER" --image-id "$HELPER_ID" --memory 768 --timeout 900 --mount "$LIVE/data:/data" -- -c "$(cat "$DRIVER_DIR/release_snapshot.py")" "$@"; }
sha_of() { python3 -c 'import json,sys; print(json.loads(sys.stdin.read().strip().splitlines()[-1])["sha256"])'; }
unit_state() {
  local state status
  if state=$(systemctl is-active "$1"); then status=0; else status=$?; fi
  case "$status:$state" in
    0:active|0:activating|0:reloading|0:deactivating|3:inactive|3:failed|3:deactivating) printf '%s' "$state";;
    *) echo "Cannot establish unit state: $1" >&2; return 2;;
  esac
}
RUN=$TARGET-$(date -u +%Y%m%dT%H%M%SZ)-$$
RECOVERY=/data/migrations/$RUN
SNAPSHOT=$RECOVERY/pre-change.sqlite
TRIAL=$RECOVERY/trial.sqlite
CODE_BACKUP=$ARCHIVE/code-$CURRENT-$RUN.tgz
PROBE=$PROJECT-release-probe-$RUN
COLLECT_TIMER=inactive
BACKUP_TIMER=inactive
TIMERS_PAUSED=0
WRITERS_UNCERTAIN=0
TRIAL_OPEN=0
PLAN=legacy
BOARD_OPEN=0
board_task() { helper /app/deploy/board_release.py "$1" /data/jobs.sqlite "$TRIAL"; }
resume_timers() {
  [ "$MANAGE_TIMERS" = 1 ] || return 0
  # The host cannot traverse data owned by the container user. Only a successful
  # absence check as that user can resume writers; permission/I/O failures hold.
  # While the marker exists, collection commands also stop on their own.
  if ! helper -c 'from pathlib import Path
try: Path("/data/.release-maintenance").stat()
except FileNotFoundError: pass
else: raise SystemExit("Maintenance remains active")'; then
    echo 'Maintenance is active or unreadable; background writers stay paused for recovery.' >&2
    return
  fi
  [ "$TIMERS_PAUSED" = 1 ] || return 0
  [ "$COLLECT_TIMER" != active ] || sudo systemctl start jobs-radar-collect.timer
  [ "$BACKUP_TIMER" != active ] || sudo systemctl start jobs-radar-backup.timer
}
release_exit() {
  helper_cli cleanup || { echo 'Auxiliary container cleanup failed; writers stay paused.' >&2; return 1; }
  if [ "$BOARD_OPEN" = 1 ]; then
    board_task cleanup || { echo 'Check board rebuild tracking before retrying.' >&2; return 1; }
  fi
  # The trial copy is scratch; the release snapshot itself stays for recovery.
  if [ "$TRIAL_OPEN" = 1 ]; then
    snapshot_tool remove "$TRIAL" >/dev/null || echo 'The trial copy remains; release.sh --prune removes it.' >&2
  fi
  [ "$WRITERS_UNCERTAIN" = 0 ] || { echo 'Writer state remains unknown; timers stay paused.' >&2; return 1; }
  resume_timers
}
trap release_exit EXIT
# Timers can already have started a unit. Wait for both writers to finish.
writers_busy() {
  [ "$MANAGE_TIMERS" = 1 ] || return 1
  local inventory state
  inventory=$(docker ps --format '{{.Names}}') || return 2
  grep -q "$PROJECT-collector-run" <<<"$inventory" && return 0
  for unit in jobs-radar-collect.service jobs-radar-backup.service; do
    state=$(unit_state "$unit") || return 2
    case "$state" in active|activating|reloading|deactivating) return 0;; esac
  done
  return 1
}
check_writers() {
  local status
  if writers_busy; then return 0; else status=$?; fi
  if [ "$status" != 1 ]; then
    WRITERS_UNCERTAIN=1
    echo 'Cannot confirm background writers are idle; release stopped before database changes.' >&2
    exit 1
  fi
  return 1
}
restore_code() {
  local archive=$1 folder=$ARCHIVE/recovery-$RUN
  mkdir -p "$folder"
  tar xzf "$archive" -C "$folder"
  rsync -a --delete --exclude=/data --exclude='/.*' "$folder/" "$LIVE/"
}
recover() {
  echo "Release recovery started after ${SECONDS}s in stage" >&2
  trap - ERR
  helper_cli cleanup --name "$PROBE" || return 1
  if [ "$ACTIVATED" = 1 ] && [ "$FAST" != 1 ]; then
    docker compose stop mcp </dev/null || true
    echo 'Activation needs review; writes may have resumed, so no database was rolled back.' >&2
    return 1
  fi
  # Each failed recovery step leaves the durable pause in place. Never start
  # an old image against an uncertain database or claim a partial restore.
  docker compose stop mcp </dev/null || return 1
  if [ "$DATA_CHANGED" = 1 ]; then
    [ "$BACKED_UP" = 1 ] || return 1
    helper /app/deploy/restore_release.py "$SNAPSHOT" /data/jobs.sqlite || return 1
  fi
  if [ "$CODE_CHANGED" = 1 ]; then restore_code "$CODE_BACKUP" || return 1; fi
  docker tag "$CURRENT_IMAGE_ID" "$IMAGE_PREFIX:0.1.0" || return 1
  if [ -n "$PREVIOUS_IMAGE" ]; then docker tag "$PREVIOUS_IMAGE" "$IMAGE_PREFIX:previous" || return 1; fi
  if [ -f "$ARCHIVE/rollback-target-$RUN" ]; then cp "$ARCHIVE/rollback-target-$RUN" .rollback-target || return 1; fi
  [ "$FAST" = 1 ] || private_probe "$CURRENT" "$CURRENT_IMAGE_ID" || return 1
  # Old images do not honor maintenance. Once the port is opened, any writes
  # must be retained even if subsequent public verification fails.
  docker compose up -d --no-build mcp </dev/null || return 1
  verify "$CURRENT" || { docker compose stop mcp </dev/null; return 1; }
  helper -c 'from pathlib import Path; Path("/data/.release-maintenance").unlink()' || return 1
  echo 'Release failed; the previous code, website and database are restored.' >&2
}
private_probe() {
  local expected=$1 image_id=$2 data=${3:-$LIVE/data} database=${4:-/data/jobs.sqlite} ready=0
  local web_args=()
  local code_args=()
  if { [ "$expected" = "$CURRENT" ] && [ "$CURRENT_RUNTIME" != "$CURRENT" ]; } ||
     { [ "$expected" = "$TARGET" ] && [ "$TARGET_RUNTIME" != "$TARGET" ]; }; then
    code_args=(--mount "$(dirname "$STAGE")/code-$expected:/code:ro" --env PYTHONPATH=/code --env PYTHONSAFEPATH=1)
  fi
  if [ -z "$REHEARSAL_ROOT" ]; then
    web_args=(--mount "$LIVE/.web:/web:ro" --env JOBS_WEB_ROOT=/web)
  fi
  # No ports and no Docker network: even a pre-maintenance image cannot receive
  # owner/plugin traffic while startup and packaged routes are being checked.
  helper_cli start --name "$PROBE" --image "$IMAGE_PREFIX:$expected" --image-id "$image_id" --mount "$data:/data" "${web_args[@]}" ${code_args[@]+"${code_args[@]}"} \
    --env JOBS_BROWSER_OBSERVE_ENABLED=1 --env JOBS_BROWSER_CONTROL_ENABLED=1 --env JOBS_DB="$database" --env JOBS_ORIGIN=https://jobs.siyidu.com \
    --env JOBS_HOST=127.0.0.1 --env JOBS_PORT=8796 -- -m jobs_radar.cli serve >/dev/null || return 1
  for i in $(seq 1 30); do
    if docker exec "$PROBE" python -c 'import urllib.request; urllib.request.urlopen("http://127.0.0.1:8796/healthz", timeout=3).close()' >/dev/null 2>&1; then
      ready=1
      break
    fi
    sleep 2
  done
  if [ "$ready" != 1 ]; then helper_cli cleanup --name "$PROBE"; return 1; fi
  if ! docker exec "$PROBE" python -c '
import urllib.request
for path in ("/", "/assets/board.js", "/assets/board.css", "/.well-known/oauth-authorization-server", "/.well-known/oauth-protected-resource/mcp"):
    with urllib.request.urlopen("http://127.0.0.1:8796" + path, timeout=10) as response:
        assert response.status == 200 and response.read(1), path
'; then helper_cli cleanup --name "$PROBE"; return 1; fi
  if [ -n "$EXPECTED_WEB" ] && [ "$expected" = "$TARGET" ]; then
    if ! docker exec "$PROBE" python -c '
import json, sys, urllib.request
with urllib.request.urlopen("http://127.0.0.1:8796/.well-known/jobs-web-release", timeout=10) as response:
    actual = json.load(response)["active"] or "bundled"
    if actual != sys.argv[1]:
        raise SystemExit(f"Website mismatch: expected {sys.argv[1]}, got {actual}")
' "$EXPECTED_WEB"; then helper_cli cleanup --name "$PROBE"; return 1; fi
  fi
  helper_cli cleanup --name "$PROBE"
}
public_checks() {
  if [ "$VERIFY_MODE" = container ]; then
    docker exec "$PROJECT-mcp-1" python -c '
import sys, urllib.request
for path in sys.argv[1:]:
    with urllib.request.urlopen("http://127.0.0.1:8796" + path, timeout=10) as response:
        assert response.status == 200 and response.read(1), path
' "$@"
    return
  fi
  local path
  for path in "$@"; do
    curl --connect-timeout 3 --max-time 10 -fsS -o /dev/null "http://127.0.0.1:8796$path" || return 1
  done
}
verify() {
  local expected=$1 ready=0
  [ "$(cat RELEASE)" = "$expected" ] || return 1
  [ "$(docker inspect -f '{{index .Config.Labels "release"}}' "$PROJECT-mcp-1")" = "$expected" ] || return 1
  # Answer as soon as the website does, not on Docker's 30-second health schedule.
  for i in $(seq 1 45); do
    if public_checks /healthz >/dev/null 2>&1; then ready=1; break; fi
    sleep 2
  done
  [ "$ready" = 1 ] || return 1
  public_checks /healthz / /assets/board.js /assets/board.css /.well-known/oauth-authorization-server /.well-known/oauth-protected-resource/mcp
}

# 1. Check the candidate while the website keeps serving.
helper -c 'from pathlib import Path
if Path("/data/.release-maintenance").exists(): raise SystemExit("An interrupted release needs review")'
if [ "$MODE" = release ] && [ -z "$REHEARSAL_ROOT" ] && { [ -f .web/state.json ] || [ -n "$REPLACE_WEB" ]; }; then
  EXPECTED_WEB=$(python3 "$DRIVER_DIR/web_release.py" prepare-service --expected="$REPLACE_WEB")
  [[ "$EXPECTED_WEB" =~ ^([a-f0-9]{32}|bundled)$ ]] || exit 1
  echo "Expected website: $EXPECTED_WEB"
fi
step_time preflight
mkdir -p "$ARCHIVE"
tar czf "$CODE_BACKUP" --exclude=./data --exclude='./.*' .
if [ "$MODE" = release ] && [ "$FAST" = 0 ] && [ -f "$STAGE/deploy/storage_plan.py" ] &&
    grep -q 'JOBS_DATABASE_MODE: ready' "$STAGE/compose.yaml"; then
  PLAN=guarded
  if [ -z "$FORCE_PAUSE" ]; then
    PLAN=$(helper /app/deploy/storage_plan.py plan /data/jobs.sqlite)
  fi
  echo "Storage plan: $PLAN" >&2
  case "$PLAN" in
    current|additive|board)
      if [ "$PLAN" != current ]; then helper /app/deploy/storage_plan.py add /data/jobs.sqlite; fi
      if [ "$PLAN" = board ]; then
        BOARD_OPEN=1
        TRIAL_OPEN=1
        board_task prepare
      else
        FAST=1
      fi ;;
    guarded) FORCE_PAUSE=careful ;;
    *) echo 'Invalid storage plan' >&2; exit 1 ;;
  esac
fi
if [ "$FAST" = 1 ]; then
  # Use the candidate interpreter and code. SQLite opens in mode=ro, including
  # when the WAL requires writable shared memory. No trial DB or migration.
  args=()
  if [ "$TARGET_RUNTIME" != "$TARGET" ]; then
    args=(--mount "$(dirname "$STAGE")/code-$TARGET:/code:ro" --env PYTHONPATH=/code --env PYTHONSAFEPATH=1)
  fi
  helper_cli run --image "$HELPER" --image-id "$HELPER_ID" --mount "$LIVE/data:/data" ${args[@]+"${args[@]}"} -- -c '
from pathlib import Path
from jobs_radar.database import require_current
require_current(Path("/data/jobs.sqlite"))'
  BEFORE=compatible
  AFTER=compatible
  echo "Compatible storage, runtime $TARGET_RUNTIME"
elif [ "$PLAN" = board ]; then
  BEFORE=old
  AFTER=rebuilt
else
  echo "Checking $TARGET on a snapshot while the website stays up"
  snapshot_tool copy /data/jobs.sqlite "$SNAPSHOT" --check >/dev/null
  if [ "$MODE" = release ]; then
    helper /app/deploy/migrate_release.py "$SNAPSHOT" --report "$RECOVERY/format-check.json" >/dev/null
  fi
  TRIAL_OPEN=1
  snapshot_tool copy "$SNAPSHOT" "$TRIAL" >/dev/null
  BEFORE=$(snapshot_tool digest "$TRIAL" | sha_of)
  private_probe "$TARGET" "$EXPECTED_IMAGE_ID" "$LIVE/data/migrations/$RUN" /data/trial.sqlite
  AFTER=$(snapshot_tool digest "$TRIAL" --remove | sha_of)
  TRIAL_OPEN=0
fi

# 2. A version that changes stored data when it starts gets paused writers and
#    a fresh snapshot taken with the website stopped, right before the change.
PAUSE=0
step_time trial
if [ "$BEFORE" != "$AFTER" ]; then
  PAUSE=1
  echo "$TARGET changes stored data when it starts; pausing background writers"
elif [ "$FORCE_PAUSE" = careful ]; then
  PAUSE=1
  echo 'Pausing background writers as requested'
else
  echo "$TARGET leaves stored data unchanged; background writers keep running"
fi
if [ "$PAUSE" = 1 ]; then
  if [ "$MANAGE_TIMERS" = 1 ]; then
    COLLECT_TIMER=$(unit_state jobs-radar-collect.timer)
    BACKUP_TIMER=$(unit_state jobs-radar-backup.timer)
    TIMERS_PAUSED=1
    sudo systemctl stop jobs-radar-collect.timer jobs-radar-backup.timer
  fi
  for i in $(seq 1 90); do check_writers || break; sleep 20; done
  if check_writers; then echo 'A writer is still running; aborted before pausing the website.' >&2; exit 1; fi
fi

step_time writer-wait
# 3. The switch: the only time the website is unavailable.
if [ -f .rollback-target ]; then cp .rollback-target "$ARCHIVE/rollback-target-$RUN"; fi
helper -c 'from pathlib import Path; p=Path("/data/.release-maintenance"); assert not p.exists(), "An interrupted release needs review"; p.write_text("release in progress")'
BACKED_UP=0
CODE_CHANGED=0
DATA_CHANGED=0
ACTIVATED=0
PAUSED_AT=$(date +%s)
trap recover ERR
docker compose stop mcp </dev/null
if [ "$PAUSE" = 1 ]; then
  snapshot_tool copy /data/jobs.sqlite "$SNAPSHOT" --replace >/dev/null
fi
BACKED_UP=1
CODE_CHANGED=1
if [ "$MODE" = release ]; then
  rsync -a --delete --exclude=/data --exclude='/.*' --exclude=__pycache__ "$STAGE/" "$LIVE/"
else
  restore_code "$TARGET_CODE"
fi
if [ "$PAUSE" = 1 ]; then
  # The new version changes the data in a container without ports, before any
  # request can reach it.
  DATA_CHANGED=1
  if [ "$PLAN" = board ]; then
    board_task publish
  fi
  private_probe "$TARGET" "$EXPECTED_IMAGE_ID"
fi
docker tag "$EXPECTED_IMAGE_ID" "$IMAGE_PREFIX:0.1.0"
# Even an unsuccessful Compose CLI may have started the public container. From
# the instant this command is issued, restoring a snapshot could discard writes.
ACTIVATED=1
docker compose up -d --no-build mcp </dev/null
step_time switch
verify "$TARGET"
if [ -n "$EXPECTED_WEB" ]; then
  python3 "$DRIVER_DIR/web_release.py" verify-service --expected="$EXPECTED_WEB"
fi
step_time health
printf '%s\n%s\n%s\n%s\n' "$CURRENT" "$CODE_BACKUP" "$CURRENT_IMAGE_ID" "$(sha256sum < "$CODE_BACKUP" | awk '{print $1}')" > .rollback-target.pending
docker tag "$CURRENT_IMAGE_ID" "$IMAGE_PREFIX:previous"
mv .rollback-target.pending .rollback-target
helper -c 'from pathlib import Path; Path("/data/.release-maintenance").unlink()'
trap - ERR
echo "Released $TARGET (previous: $CURRENT; mode: $MODE; writers: $([ "$PAUSE" = 1 ] && echo paused || echo kept); website paused $(( $(date +%s) - PAUSED_AT )) s)"
# Daily backup owns retention. No database scan under the activation lock.
