#!/bin/sh
# T1/T2: the worker's polish chain (PRD FR-VO-2; apps/worker/src/audio/polish.ts),
# two-pass loudnorm to -14 LUFS, 48 kHz mono 16-bit. Usage: polish.sh <in.wav> <out.wav>
set -eu
F="afftdn=nr=12:nf=-50,highpass=f=80,equalizer=f=250:t=q:w=1:g=-2,equalizer=f=3500:t=q:w=1.2:g=2,silenceremove=start_periods=1:start_threshold=-50dB:stop_periods=-1:stop_duration=0.2:stop_threshold=-50dB:stop_silence=0,acompressor=threshold=-24dB:ratio=3:attack=5:release=80:makeup=2"
L="loudnorm=I=-14:TP=-1.5:LRA=11"
m=$(ffmpeg -hide_banner -nostats -i "$1" -af "$F,$L:print_format=json" -f null - 2>&1 | sed -n '/^{/,/^}/p')
v() { printf '%s' "$m" | sed -n "s/.*\"$1\" : \"\([^\"]*\)\".*/\1/p"; }
ffmpeg -hide_banner -loglevel error -y -i "$1" \
  -af "$F,$L:measured_I=$(v input_i):measured_TP=$(v input_tp):measured_LRA=$(v input_lra):measured_thresh=$(v input_thresh):offset=$(v target_offset):linear=true" \
  -ar 48000 -ac 1 -c:a pcm_s16le "$2"
