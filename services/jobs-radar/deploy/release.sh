#!/bin/bash
# Release committed source using an explicitly identified prebuilt image.
# Production consumes verified artifacts from a local or GitHub-hosted build.
set -euo pipefail
HOST=${JOBS_RADAR_HOST:-}
KEY=${JOBS_RADAR_KEY:-$HOME/.ssh/Siyi.pem}
LIVE=/home/ubuntu/siyi/jobs-radar
STAGE_ROOT=/home/ubuntu/siyi/jobs-radar-stage
ARCHIVE=/home/ubuntu/siyi/jobs-radar-archive
MODE=${1:-release}
if [ "$#" -gt 0 ]; then shift; fi
ENTRY_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
step_time() { echo "Release $1 ${SECONDS}s" >&2; SECONDS=0; }
remote() {
  if [ "${JOBS_RELEASE_LOCAL:-}" = 1 ]; then
    # Gateway supplies no shell input. Only the fixed commands below run locally.
    if [ "$#" = 1 ]; then bash -c "$1"; else "$@"; fi
    return
  fi
  [ -n "$HOST" ] || { echo 'Set JOBS_RADAR_HOST for the authorized deployment destination.' >&2; return 2; }; python3 "$ENTRY_DIR/host_command.py" --timeout 3600 -- ssh -o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=4 -i "$KEY" "$HOST" "$@"; }
if [ "$MODE" = --release-code ]; then
  cd "$(git rev-parse --show-toplevel)"
  ENTRY_DIR=$PWD/services/jobs-radar/deploy
  BASE=$(remote cat "$LIVE/RELEASE")
  [[ "$BASE" =~ ^[0-9a-f]{12}$ ]] || exit 1
  PACKAGE=$(mktemp)
  trap 'unlink "$PACKAGE"' EXIT
  META=$(python3 "$ENTRY_DIR/code_release.py" package "$BASE" "$PACKAGE" "$@")
  read -r SHA FULL_SHA HASH BYTES <<<"$META"
  [[ "$SHA" =~ ^[a-f0-9]{12}$ && "$FULL_SHA" =~ ^[a-f0-9]{40}$ && "$HASH" =~ ^[a-f0-9]{64}$ ]] || exit 1
  echo "Checked $SHA against $BASE in ${SECONDS}s ($BYTES bytes)"
  # Keep the source private until the complete compressed archive is verified.
  STAGE=$STAGE_ROOT/import-$FULL_SHA-$(python3 -c 'import secrets;print(secrets.token_hex(6))')
  remote "umask 077; mkdir $STAGE && cat > $STAGE.tar.gz" < "$PACKAGE"
  remote bash -s -- "$LIVE" "$STAGE" "$ARCHIVE" "$SHA" "$FULL_SHA" "$BASE" "$HASH" <<'SWITCH'
set -euo pipefail
live=$1 stage=$2 archive=$3 short=$4 commit=$5 base=$6 hash=$7
test "$(sha256sum < "$stage.tar.gz" | cut -d' ' -f1)" = "$hash"
tar -xzf "$stage.tar.gz" -C "$stage"
unlink "$stage.tar.gz"
echo "$short" > "$stage/RELEASE"
exec bash "$stage/deploy/switch_release.sh" "$short" "$live" "$stage" "$archive" "" "code=$base:$commit"
SWITCH
  echo "Code release total ${SECONDS}s"
  exit 0
fi
case "$MODE" in --build-web|--verify-web|--release-web|--rollback-web|--web-status)
  exec node "$ENTRY_DIR/web_release.mjs" "$MODE" "$@";;
esac
case "$MODE" in release|--build|--rollback|--prune) ;; *) echo 'Unknown release mode' >&2; exit 2;; esac
if [ "$MODE" = --build ]; then
  [ "$#" = 0 ] || { echo 'Local builds accept no host or builder overrides.' >&2; exit 2; }
  exec python3 "$ENTRY_DIR/local_build.py" build
fi

if [ "$MODE" = --rollback ]; then
  [ "$#" = 0 ] || { echo 'Rollback uses its recorded image/archive; no candidate arguments are accepted.' >&2; exit 2; }
  # The last committed release installed its matching transaction driver.
  remote bash "$LIVE/deploy/switch_release.sh" --rollback "$LIVE" "$STAGE_ROOT/rollback" "$ARCHIVE"
  exit $?
fi
if [ "$MODE" = --prune ]; then
  # Dry run by default. Rules travel over stdin, so a full disk that blocks the
  # next release can still be recovered without copying files to the server.
  [ "$#" = 0 ] || { [ "$#" = 1 ] && [ "$1" = --apply ]; } || { echo 'Retention accepts only --apply' >&2; exit 2; }
  if [ "$#" = 1 ]; then
    cd "$(git rev-parse --show-toplevel)"
    CHANGES=$(git status --porcelain -- services/jobs-radar)
    [ -z "$CHANGES" ] || { echo 'services/jobs-radar has uncommitted changes; commit them first.' >&2; exit 1; }
  fi
  remote flock -n "$(dirname "$LIVE")/.jobs-radar-release-host.lock" flock -n "$LIVE/.release.lock" \
    sudo -n python3 - --live "$LIVE" --stage "$STAGE_ROOT" --archive "$ARCHIVE" "$@" < "$ENTRY_DIR/prune_releases.py"
  exit $?
fi
ARTIFACT=
# --careful pauses writers and stops the website for the snapshot even when the
# trial start shows that the new version leaves stored data unchanged.
CAREFUL=
WEB_OPTION=
if [ "$#" -ge 4 ] && [ "$3" = --replace-web ]; then
  [[ "$4" =~ ^[a-f0-9]{32}$ ]] || { echo 'Expected active website ID' >&2; exit 2; }
  WEB_OPTION=replace-web=$4
  set -- "$1" "$2" "${@:5}"
fi
if [ "$#" = 3 ] && [ "$3" = --careful ]; then CAREFUL=careful; set -- "$1" "$2"; fi
if [ "$#" = 2 ] && [ "$1" = --artifact ]; then
  ARTIFACT=$(cd "$2" && pwd)
  IMAGE_ID=$(python3 "$ENTRY_DIR/local_build.py" verify --artifact "$ARTIFACT")
elif [ "$#" = 2 ] && [ "$1" = --image-id ] && [[ "$2" =~ ^sha256:[a-f0-9]{64}$ ]]; then
  IMAGE_ID=$2
else
  echo 'Release requires --artifact <local build directory> or --image-id sha256:<64 hex> for exact committed source, optionally followed by --careful. No production image will be built.' >&2
  exit 2
fi

cd "$(git rev-parse --show-toplevel)"
if [ -n "$(git status --porcelain -- services/jobs-radar)" ]; then
  echo 'services/jobs-radar has uncommitted changes; commit them first.' >&2
  exit 1
fi
SHA=$(git rev-parse --short=12 HEAD)
FULL_SHA=$(git rev-parse HEAD)
[ "$(git rev-parse --verify "$SHA^{commit}")" = "$FULL_SHA" ] || { echo 'Commit abbreviation is ambiguous.' >&2; exit 1; }
STAGE=$STAGE_ROOT/$SHA
step_time verify-source
# Check before even transferring an image archive; uploading first can fill the
# disk before import/switch preflights get a chance to refuse the release.
TRANSFER_BYTES=0
if [ -n "$ARTIFACT" ]; then
  TRANSFER_BYTES=$(python3 -c 'from pathlib import Path; import sys; p=Path(sys.argv[1]); print(sum((p/n).stat().st_size for n in ("source.tar","image.tar","manifest.json")))' "$ARTIFACT")
fi
remote sudo -n python3 - "$LIVE/data/jobs.sqlite" "$LIVE/data/migrations" "$TRANSFER_BYTES" < "$ENTRY_DIR/../jobs_radar/capacity.py" \
  || { echo 'Review reclaimable release copies with: release.sh --prune' >&2; exit 1; }
if [ -n "$ARTIFACT" ]; then
  IMPORT=$STAGE_ROOT/import-$FULL_SHA-$(python3 -c 'import secrets;print(secrets.token_hex(6))')
  # Transfer data only; production runs the importer from committed source.
  remote "umask 077; mkdir -p $IMPORT $STAGE"
  for file in source.tar image.tar manifest.json; do
    remote "umask 077; cat > $IMPORT/$file" < "$ARTIFACT/$file"
  done
  SOURCE_SHA=$(shasum -a 256 < "$ARTIFACT/source.tar" | awk '{print $1}')
  remote bash -s -- "$IMPORT/source.tar" "$SOURCE_SHA" "$STAGE" <<'SOURCE'
set -euo pipefail
[ "$(sha256sum < "$1" | awk '{print $1}')" = "$2" ] || { echo 'Transferred source archive changed' >&2; exit 1; }
tar -xf "$1" -C "$3"
SOURCE
  step_time transfer
  IMPORTED=$(remote python3 "$STAGE/deploy/import_image.py" --folder "$IMPORT" --commit "$FULL_SHA")
  [ "$IMPORTED" = "$IMAGE_ID" ] || { echo 'Imported image identity differs' >&2; exit 1; }
fi
step_time import
# After any verified artifact import, check activation identity before copying
# release source again, pausing the service or creating a candidate container.
remote bash -s -- "$SHA" "$IMAGE_ID" "$FULL_SHA" <<'VERIFY'
set -euo pipefail
expected_commit=$1
expected_image=$2
docker() { timeout --signal=TERM --kill-after=5s 30s docker "$@"; }
[ "$(docker image inspect "$expected_image" --format '{{.Id}}')" = "$expected_image" ] || { echo 'Image ID mismatch' >&2; exit 1; }
[ "$(docker image inspect "$expected_image" --format '{{index .Config.Labels "release"}}')" = "$expected_commit" ] || { echo 'Image commit does not match the committed source' >&2; exit 1; }
[ "$(docker image inspect "$expected_image" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')" = "$3" ] || { echo 'Full image commit differs' >&2; exit 1; }
[[ "$(docker image inspect "$expected_image" --format '{{index .Config.Labels "jobs.tests.sha256"}}')" =~ ^[a-f0-9]{64}$ ]] || { echo 'Image has no committed passing-test receipt; rebuild through release.sh --build' >&2; exit 1; }
[ "$(docker image inspect "jobs-radar:$expected_commit" --format '{{.Id}}')" = "$expected_image" ] || { echo 'Commit image tag differs from the requested immutable ID' >&2; exit 1; }
VERIFY
echo "Staging $SHA"
# Separate commits never overwrite another release's staged source.
git archive --format=tar "$FULL_SHA" services/jobs-radar |
  remote "mkdir -p $STAGE && tar -x -C $STAGE --strip-components=2"

remote "printf '%s\\n' $SHA > $STAGE/RELEASE"
step_time stage
OUTPUT=$(remote bash "$STAGE/deploy/switch_release.sh" "$SHA" "$LIVE" "$STAGE" "$ARCHIVE" "$IMAGE_ID" $WEB_OPTION $CAREFUL)
echo "$OUTPUT"
grep -q "^Released $SHA " <<<"$OUTPUT" || { echo 'Release did not complete; check the server.' >&2; exit 1; }
