#!/usr/bin/env bash
# Two-pass loudness normalisation to -14 LUFS, true peak <= -1.5 dBTP, padded
# or trimmed to an exact duration, 48 kHz stereo (PRD FR-VO-2 step 4, TRD §8).
# usage: loudnorm.sh <in> <out.wav> <seconds>
set -euo pipefail
in="$1"; out="$2"; dur="$3"
pre="apad=whole_dur=${dur},atrim=0:${dur}"
m=$(ffmpeg -hide_banner -i "$in" -af "${pre},loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json" -f null - 2>&1 | sed -n '/^{/,/^}/p')
get() { echo "$m" | jq -r ".$1"; }
ffmpeg -loglevel error -y -i "$in" \
  -af "${pre},loudnorm=I=-14:TP=-1.5:LRA=11:measured_I=$(get input_i):measured_TP=$(get input_tp):measured_LRA=$(get input_lra):measured_thresh=$(get input_thresh):offset=$(get target_offset):linear=true" \
  -ar 48000 -ac 2 "$out"
