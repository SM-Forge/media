# T1/T2 — the owner's cloned voice (V1-27)

Throw-away scripts for the blind listening test. They run in the worker's
clone environment (`../../apps/worker/clone`, with `librosa` from Chatterbox's
own dependencies; the T1a one was removed in SEC-1, #141). Results: `docs/phase0/T1-T2.md`. The owner's samples and
every take stay outside the repository, and are never committed.

```bash
CB="uv run --frozen --no-build --project ../../apps/worker/clone python"
$CB pick_ref.py <sample.wav> <ref.wav>                       # the 10 s reference
$CB clone.py tts en fixtures/en.txt <ref-en.wav> <raw.wav>   # approach A
$CB clone.py tts fr <respelled.txt> <ref-fr.wav> <raw.wav>   # the French clone
$CB clone.py vc <ref-en.wav> <raw.wav> <kokoro-s00.wav> ...  # approach B: one input per sentence
$CB variants.py <variants.txt> <ref-fr.wav> <out-dir>        # respellings, one WAV per line
./polish.sh <raw.wav> <take.wav>                             # the worker's polish chain, -14 LUFS
```

For approach B, the stock inputs come from the worker's Kokoro environment,
one sentence per file: `apps/worker/voice/kokoro_tts.py <sNN.txt> am_michael
<sNN.wav> 1.4`. Each take is then brought to the house pace with FFmpeg
`atempo`.
