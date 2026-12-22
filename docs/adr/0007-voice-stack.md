# ADR-M7 (0007) — Voice stack

- **Status:** Draft (2026-12-22, from Phase 0). Final after T1/T2 with the
  owner's voice (V1-27, after CP-1).
- **Requirements:** PRD FR-VO-1 to FR-VO-5; TRD §2, §7, §12; TC-8

## Context

Every video needs a narration in EN or FR. Two sources are required
(FR-VO-1): a library (stock) voice, and the owner's cloned voice, which is
mandatory on `fr` channels (FR-VO-3). The worker runs on the owner's Mac
(`macos-gpu`) in the local stage, and later on a CPU-only homelab VM
(`linux-cpu`, about 4 CPUs and 6 GB). Only free, self-hosted engines are
allowed (PRD C-COST, C-AI).

T1a (`docs/phase0/T1a.md`) measured three candidates with stock voices:

| Engine       | Generation per 60 s of audio, `macos-gpu` | `linux-cpu`       | Cloning                |
| ------------ | ----------------------------------------- | ----------------- | ---------------------- |
| Kokoro-82M   | 4.9 s (EN), 5.3 s (FR)                    | 18 s, ≤ 4.2 GB    | no                     |
| Chatterbox   | 179 s (EN), 301 s (FR)                    | 424–426 s, 6.3 GB | zero-shot, from a clip |
| OpenVoice v2 | not runnable on macOS 27                  | not measurable    | tone-colour converter  |

## Decision (draft)

1. **Library voices: Kokoro-82M** (Apache-2.0), voices chosen per channel
   (`af_heart` and `ff_siwis` are the defaults measured). It runs on both
   runtimes at a small fraction of the time budget.
2. **The owner's clone: Chatterbox** (MIT) on `macos-gpu` only, as the
   candidate for T1/T2. EN uses the English model; FR uses the Multilingual
   model. Text goes in sentence by sentence.
3. **OpenVoice v2 is not used.** It does not run on macOS 27, and its own
   requirements pull in the `openai` SDK, which PRD C-AI forbids.
4. Every voice output goes through the FFmpeg polish chain (FR-VO-2), then
   whisper.cpp for word timings (FR-VO-5), whatever the engine.
5. The engines run in pinned Python environments managed by uv (torch 2.15.0
   for Kokoro, Chatterbox's own pins), with the CPU wheel index on Linux.

## Alternatives

- **Chatterbox for everything:** one engine, but 35–60× slower than Kokoro
  for stock voices, and it does not fit `linux-cpu`.
- **A paid TTS API:** excluded by PRD C-COST.
- **MLX ports of the engines:** not measured; worth a look only if Chatterbox
  on MPS turns out too slow in T1/T2.

## Consequences

- Library voices need no GPU, so the production worker can run them on the
  CPU-only VM.
- **Production gap:** a cloned voice needs a GPU. With this decision the
  production stage either keeps clone jobs on the Mac, or adds a GPU option.
  That choice is made at the production stage.
- French clones are borderline on the Mac (5.0 min per 60 s in T1a). If T1/T2
  confirm Chatterbox, the voice job generates sentences in parallel or caches
  the speaker embedding (V1-17).
- The Python stacks are fragile (torch, setuptools pins); the worker image and
  the native worker pin them, and a version bump re-runs T1a.

## Revisit when

- T1/T2 (V1-27): the owner rejects the Chatterbox clone, or prefers native
  English delivery for `en` channels (FR-VO-4).
- A free engine with cloning runs on `linux-cpu` within the time budget.
