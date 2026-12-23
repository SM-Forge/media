# ADR-M7 (0007) — Voice stack

- **Status:** Accepted (2026-12-23, after T1/T2, V1-27). The draft dates
  from Phase 0 (2026-12-22).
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

[T1/T2](../phase0/T1-T2.md) then put the owner's clone to a blind
listening test: two English approaches (FR-VO-4) and the French clone with
and without respelled tech words (FR-VO-3).

## Decision

1. **Library voices: Kokoro-82M** (Apache-2.0), voices chosen per channel
   (`af_heart` and `ff_siwis` are the defaults measured). It runs on both
   runtimes at a small fraction of the time budget.
2. **The owner's clone: Chatterbox** (MIT) on `macos-gpu` only, text in
   sentence by sentence, from a 10 s reference clip of the owner's sample:
   - **English (FR-VO-4, approach B, owner's pick EN-1):** Kokoro speaks the
     script with a native English voice (`am_michael`), then Chatterbox voice
     conversion gives it the owner's timbre. That costs about 2 min per 60 s.
   - **French (FR-VO-3, owner's pick FR-2):** the Chatterbox Multilingual
     clone, after a respelling lexicon turns English tech words into French
     spellings that read right (`git` → `guite`). The lexicon applies only to
     the text sent to the engine; the captions keep the real words. That
     costs about 9 min per 60 s.
   - The takes are sped up with FFmpeg `atempo` to the channel's pace,
     because Chatterbox has no speed setting.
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
- French clones are slow on the Mac (about 9 min per 60 s in T1/T2). That is
  inside NFR-3's 60 min, but the voice job reports progress, and may later
  generate sentences in parallel or cache the speaker embedding.
- The owner accepted the clone's quality for now, not as final: a later pass
  (QR-2, #134) may change engines or settings. That is a new decision here.
- The Python stacks are fragile (torch, setuptools pins); the worker image and
  the native worker pin them, and a version bump re-runs T1a.

## Revisit when

- The quality pass (QR-2, #134) finds a better free clone or settings.
- A free engine with cloning runs on `linux-cpu` within the time budget.
