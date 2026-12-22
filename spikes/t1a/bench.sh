#!/usr/bin/env bash
# Runs one T1a engine script and records wall time and peak memory.
# usage: bench.sh <engine-dir> <lang en|fr> <out-dir>
# The engine script prints one JSON line: {engine, lang, voice, device, audioSec, genSec, loadSec, wav}.
set -euo pipefail
cd "$(dirname "$0")"
engine="$1"; lang="$2"; out="$3"
mkdir -p "$out"
if [[ "$(uname -s)" == "Darwin" ]]; then
  /usr/bin/time -l uv run --project "$engine" -q python "$engine/tts.py" "fixtures/$lang.txt" "$lang" "$out" 2> "$out/$engine-$lang.time" | tail -1 > "$out/$engine-$lang.json"
  peak=$(awk '/maximum resident set size/{print $1}' "$out/$engine-$lang.time")
else
  uv run --project "$engine" -q python "$engine/tts.py" "fixtures/$lang.txt" "$lang" "$out" | tail -1 > "$out/$engine-$lang.json"
  peak=$(cat /sys/fs/cgroup/memory.peak)
fi
jq -c --argjson peak "${peak:-null}" --arg rt "${WORKER_RUNTIME:-macos-gpu}" '. + {runtime: $rt, peakBytes: $peak, rtf: (.genSec / .audioSec), genSecPer60s: (60 * .genSec / .audioSec)}' "$out/$engine-$lang.json"
