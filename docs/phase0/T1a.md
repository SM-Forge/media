# T1a — Voice engines with stock voices (P0-04)

```yaml
test: T1a
task: P0-04 (#12)
date: 2026-12-22
runtimes: macos-gpu (native, MPS), linux-cpu (container, 4 CPUs, 6 GB, no swap)
verdict: PASS (objective gate), with Kokoro in both languages
```

## What was measured

- **Text:** the same narration as a 60 s reel, about Git internals:
  `spikes/t1a/fixtures/en.txt` (156 words) and `fr.txt` (144 words). Each
  engine reads the whole text once; generation time is normalised to
  **seconds of generation per 60 s of audio**.
- **Engines and stock voices** (no cloning; the owner's clone is tested at
  CP-1, V1-27):

| Engine                 | Version                                        | EN voice         | FR voice                              | Licence (code / weights) |
| ---------------------- | ---------------------------------------------- | ---------------- | ------------------------------------- | ------------------------ |
| Kokoro-82M             | `kokoro` 0.9.4, `misaki` 0.9.4, torch 2.15.0   | `af_heart`       | `ff_siwis`                            | Apache-2.0 / Apache-2.0  |
| Chatterbox             | `chatterbox-tts` 0.1.7, torch 2.6.0            | built-in default | built-in default (Multilingual model) | MIT / MIT                |
| OpenVoice v2 (MeloTTS) | `melotts` 0.1.2 @ `209145371cff`, torch 2.14.1 | `EN-US`          | `FR`                                  | MIT / MIT                |

- **Commands:** `spikes/t1a/README.md`. The Chatterbox and OpenVoice
  environments were removed in SEC-1 (#141), for their known advisories; they
  are in Git history up to `38ee146`. Chatterbox now lives in the worker's
  clone project, `apps/worker/clone`. On `macos-gpu`, peak memory is the
  maximum resident set size (`/usr/bin/time -l`). On `linux-cpu` it is the
  container's cgroup `memory.peak`, which also counts the page cache (model
  files), so those numbers are upper bounds.
- **Samples** (WAV, for the owner to listen to) are stored outside Git, in the
  owner's workspace: `projects/SM-Forge-Media/phase0/t1a-samples/{macos-gpu,linux-cpu}/`.

## Results

Generation time per 60 s of audio (lower is better). The gate is ≤ 300 s on
`macos-gpu`.

| Engine     | Lang  | `macos-gpu` (Apple M5, MPS) | `linux-cpu` (4 CPUs)  | Peak memory Mac / Linux | Model load Mac / Linux |
| ---------- | ----- | --------------------------- | --------------------- | ----------------------- | ---------------------- |
| Kokoro     | EN    | **4.9 s** (RTF 0.08)        | **18.3 s** (RTF 0.30) | 1.37 GB / 3.96 GB       | 1.3 s / 11.6 s¹        |
| Kokoro     | FR    | **5.3 s** (RTF 0.09)        | **18.6 s** (RTF 0.31) | 1.30 GB / 4.21 GB       | 0.9 s / 0.9 s          |
| Chatterbox | EN    | 178.6 s (RTF 2.98)          | 424.1 s (RTF 7.07)    | 5.25 GB / 6.28 GB²      | 12.2 s / 60.1 s        |
| Chatterbox | FR    | 300.7 s (RTF 5.01)          | 426.3 s (RTF 7.10)    | 5.23 GB / 6.30 GB²      | 10.8 s / 72.2 s        |
| OpenVoice  | EN/FR | not measured (finding 4)    | not measured          | —                       | —                      |

¹ The first Linux run also downloaded the spaCy English model.
² At the container's 6 GB cap (6.44 GB): one more process would hit the OOM killer.

Raw lines: Mac `spikes/out/t1a-macos.jsonl`, Linux `spikes/out/t1a-linux.jsonl`
(ignored by Git).

**Objective gate (≤ 5 min of generation per 60 s of audio on `macos-gpu`;
recorded on `linux-cpu`; samples outside Git): PASS.** Kokoro takes about 5 s
per 60 s in both languages. Chatterbox passes in English (3.0 min) and misses
by 0.7 s in French (5.01 min).

## Findings for later tasks

1. **Kokoro is fast enough for any runtime.** It runs 37× faster than
   Chatterbox on the Mac. On the CPU-only container it still needs only about
   18 s per 60 s, so stock voices need no GPU in production (NFR-3, the
   production gap in P0-05).
2. **Chatterbox needs the GPU.** On `linux-cpu` it takes about 7 min per 60 s
   and peaks at the 6 GB cap. On the Mac it is usable for English and
   borderline for French. Its value is zero-shot cloning from a reference
   sample, which Kokoro cannot do. That decision belongs to T1/T2 with the
   owner's own voice after CP-1 (V1-27).
3. **Kokoro has no voice cloning.** A channel that uses the owner's clone
   (FR-VO-1) needs a cloning engine. Kokoro covers the library voices.
4. **OpenVoice v2 could not be measured.**
   - On the Mac, the SciPy 1.15.3 wheel for Python 3.10 (MeloTTS needs 3.10) is
     rejected by the macOS 27 loader (`__thread_bss` section error).
   - OpenVoice's own requirements pin numpy 1.22 and pull in the `openai` SDK,
     which the project forbids (PRD C-AI), so only MeloTTS was installed.
   - On Linux, MeloTTS downloads a 526 MB Japanese dictionary (UniDic) at run
     time even for EN and FR, and its environment broke on re-sync.
     It is dropped from the shortlist. Kokoro covers stock voices, and
     Chatterbox covers cloning.
5. **The Python stacks are fragile; the worker must pin them** (V1-17):
   - Kokoro needs torch 2.15.0. torch 2.16 removed `torch.jit.script`, which
     `misaki[en]` uses through `curated-transformers`.
   - Chatterbox needs `setuptools<81`. Without `pkg_resources` its Perth
     watermarker is `None` and generation fails.
   - The Multilingual checkpoint was saved on CUDA. It loads only with
     `torch.load(map_location="cpu")`.
   - PyTorch on Linux must come from the CPU wheel index, otherwise uv pulls
     the CUDA build (GBs).
6. **Chatterbox watermarks its output** (Perth, imperceptible). This is fine
   for publishing; it is worth knowing when comparing audio.
7. **Chatterbox generates sentence by sentence.** It is tuned for short
   inputs, so the script splits on sentence ends and concatenates. The voice
   job (V1-17) should do the same, then run the FFmpeg polish chain
   (FR-VO-2).

## Engine shortlist (input to the draft ADR-M7, P0-05)

| Use                               | Engine     | Runtime                          |
| --------------------------------- | ---------- | -------------------------------- |
| Library (stock) voices, EN and FR | Kokoro     | Any: `macos-gpu` and `linux-cpu` |
| Owner's clone (decided by T1/T2)  | Chatterbox | `macos-gpu` only                 |
