#!/usr/bin/env bash
# Runs a command in the linux-cpu runtime: 4 CPUs, 6 GB, no swap (TRD §12).
# Linux node_modules and .venv live in Docker volumes, so they never mix with
# the Mac's. Prints the container's peak memory (cgroup v2) at the end.
# usage: bin/linux-cpu.sh <workdir under spikes/> <command…>
set -euo pipefail
cd "$(dirname "$0")/.."
CONTEXT="${SPIKES_DOCKER_CONTEXT:-colima-media-cpu}"
IMAGE="${SPIKES_IMAGE:-media-spikes-linux-cpu:p0}"
WORKDIR="$1"; shift
exec docker --context "$CONTEXT" run --rm --cpus 4 --memory 6g --memory-swap 6g \
  -v "$PWD:/spikes" \
  -v media-spikes-remotion-nm:/spikes/remotion/node_modules \
  -v media-spikes-t4-nm:/spikes/t4/node_modules \
  -v media-spikes-venv:/spikes/python/.venv \
  -v media-spikes-cache:/root/.cache \
  -w "/spikes/$WORKDIR" "$IMAGE" \
  bash -c "$* ; rc=\$?; echo \"{\\\"peakMemoryBytes\\\": \$(cat /sys/fs/cgroup/memory.peak 2>/dev/null || echo null)}\"; exit \$rc"
