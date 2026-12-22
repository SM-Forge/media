#!/bin/sh
# Runs the TS-3 scene snapshots on the reference platform (the CI runner's
# Ubuntu 24.04) from any machine with Docker. UPDATE_SNAPSHOTS=1 rewrites the
# stored PNGs; a failing run leaves <name>.actual.png next to the snapshot.
set -eu
root=$(cd "$(dirname "$0")/../../.." && pwd)
snapshots="$root/packages/scenes/test/__snapshots__"
image=media-scenes-snapshots
docker build -q -t "$image" "$root/packages/scenes/test/snapshot" >/dev/null
docker run --rm -e UPDATE_SNAPSHOTS="${UPDATE_SNAPSHOTS:-}" \
  -v "$root:/src:ro" -v "$snapshots:/snapshots" "$image" sh -c '
    set -eu
    mkdir /work
    cd /src
    tar --exclude=./.git --exclude="*/node_modules" --exclude=./node_modules \
      --exclude=./spikes --exclude="*/dist" -cf - . | tar -C /work -xf -
    cd /work
    npm ci --ignore-scripts --no-audit --no-fund --loglevel=error
    cd packages/scenes
    status=0
    npx vitest run test/snapshots.test.ts || status=$?
    rm -f /snapshots/*.actual.png
    if [ "${UPDATE_SNAPSHOTS:-}" = 1 ]; then
      cp test/__snapshots__/*.png /snapshots/
    else
      for f in test/__snapshots__/*.actual.png; do
        if [ -e "$f" ]; then cp "$f" /snapshots/; fi
      done
    fi
    exit $status
  '
