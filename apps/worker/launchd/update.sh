#!/bin/sh
# Updates the native worker's checkout to `main` and builds it (V12-12,
# ADR-M13, TRD §10.2). start.sh runs it before it signs in to Infisical, so
# no build script ever sees a secret. The working directory is the checkout.
#
# It never keeps the worker from starting: with no network, or when a build
# fails, the version that worked runs. The state is in
# ~/.local/state/media-worker:
#   built   the commit whose build succeeded last
#   failed  the commit it could not update to; tried again after an hour
# Switch it off:  touch ~/.config/media-worker/no-self-update
set -u

state="$HOME/.local/state/media-worker"
mkdir -p "$state"

log() {
  printf '{"level":%s,"time":%s000,"msg":"self-update: %s"}\n' "$1" "$(date +%s)" "$2"
}

# A Python environment (the clone's, the directed voice's, the sounds') that
# is installed and changed since `built_from`, the commit it was last synced
# for: only then, because it is large. Its script fetches a new model.
sync_python() {
  if [ ! -d "$1/.venv" ] || git diff --quiet "$built_from" HEAD -- "$1"; then
    return 0
  fi
  uv sync --frozen --no-build --quiet --project "$1" &&
    uv run --frozen --no-build --quiet --project "$1" \
      python "$1/$2"
}

build() {
  # As in the images: no install script of a dependency runs.
  npm ci --ignore-scripts --no-audit --no-fund --loglevel=error &&
    npm run build --silent &&
    sync_python apps/worker/clone fetch_models.py &&
    sync_python apps/worker/directed fetch_models.py &&
    sync_python apps/worker/sounds install.py
}

head="$(git rev-parse HEAD)"
built="$(cat "$state/built" 2>/dev/null || true)"
failed="$(find "$state" -name failed -mmin -60 -exec cat {} \;)"

target="$head"
if git fetch --quiet origin main; then
  target="$(git rev-parse FETCH_HEAD)"
else
  log 40 "main could not be fetched"
fi
if [ "$target" = "$failed" ]; then target="$head"; fi
if [ "$target" = "$head" ] && [ "$head" = "$built" ]; then exit 0; fi

if [ "$target" != "$head" ]; then
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    log 40 "the checkout has local changes, not updated"
    printf '%s\n' "$target" >"$state/failed"
    exit 0
  fi
  if ! git merge --quiet --ff-only "$target"; then
    log 40 "the checkout is not behind main, not updated"
    printf '%s\n' "$target" >"$state/failed"
    exit 0
  fi
fi

built_from="${built:-$head}"
if build; then
  git rev-parse HEAD >"$state/built"
  rm -f "$state/failed"
  log 30 "built $(git rev-parse --short HEAD)"
  exit 0
fi

log 50 "the build of $(git rev-parse --short HEAD) failed"
if [ "$target" = "$head" ]; then exit 1; fi

# Back to the commit that worked.
printf '%s\n' "$target" >"$state/failed"
git reset --quiet --hard "$head"
built_from="$target"
if build; then
  printf '%s\n' "$head" >"$state/built"
  log 40 "back on $(git rev-parse --short HEAD)"
  exit 0
fi
log 50 "the build of $(git rev-parse --short HEAD) failed too"
exit 1
