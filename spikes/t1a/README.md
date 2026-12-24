# T1a — voice engines with stock voices (P0-04)

Throw-away benchmark: one uv project per engine, each with a `tts.py` that reads
a fixture text, writes a WAV and prints one JSON line. `bench.sh` adds wall
time and peak memory. Results: `docs/phase0/T1a.md`. Samples are written
outside the repository and never committed.

```bash
# macos-gpu (native, MPS)
./bench.sh kokoro en <out-dir>        # also: fr

# linux-cpu (container, 4 CPUs / 6 GB): sync first, then one container per run
ENV="UV_PROJECT_ENVIRONMENT=/root/.cache/venvs/t1a-kokoro WORKER_RUNTIME=linux-cpu"
../bin/linux-cpu.sh t1a "$ENV uv sync --project kokoro -q"
../bin/linux-cpu.sh t1a "$ENV ./bench.sh kokoro en /spikes/out/t1a-linux"
```

The `chatterbox/` and `openvoice/` environments were removed in SEC-1 (#141),
for their known advisories: they are in Git history up to `38ee146`. OpenVoice
could not be measured (see the report); Chatterbox is now the worker's clone
project, `apps/worker/clone`.
