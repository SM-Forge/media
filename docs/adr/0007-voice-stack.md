# ADR-M7 (0007) — Voice stack

- **Status:** Accepted (2026-12-23, after T1/T2, V1-27). The draft dates
  from Phase 0 (2026-12-22).
- **Amended:** 2026-12-24 (V12-07a, #155): settings and named voices, below.
- **Amended:** 2026-12-24 (V12-21, #199): the directed voice, below.
- **Requirements:** PRD FR-VO-1 to FR-VO-10; TRD §2, §7, §12; TC-8

## Context

Every video needs a narration in EN or FR. Two sources are required
(FR-VO-1): a library (stock) voice, and the owner's cloned voice, which is
mandatory on `fr` channels at the time (FR-VO-3). The worker runs on the owner's Mac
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

## Amendment: settings and named voices (V12-07a)

The owner tunes a voice in the Studio until they like it (FR-VO-7) and saves
it (FR-VO-8). The engines stay the same.

1. **Only settings an engine really applies.** Kokoro has a speed, and no
   pitch or emotion. Chatterbox has an exaggeration, a temperature and a
   seed, and no speed. Everything else is done to the text before the engine
   or in the polish chain after it, for both. The list and the ranges are in
   TRD §7.
2. **Ranges narrower than the engines'.** Chatterbox accepts more, but
   becomes unstable at the ends: exaggeration stays in 0.2–0.8 and
   temperature in 0.5–1.1. The middle of each scale is the engine's default,
   so a voice without settings is the voice the owner accepted in T1/T2.
3. **A channel holds a copy of the version it uses**, and the link to it. A
   job reads the channel only, a new version changes no channel, and an
   archive (FR-CH-2) is complete by itself.
4. **`fr` channels may use a library voice** (the owner's decision, #126).
   Kokoro has one French voice, `ff_siwis`. Another free French engine would
   be a new decision here, by the owner.

## Amendment: the directed voice (V12-21)

The quality pass (#134) asks for a stock voice that sounds more human, with
emotion and energy. Kokoro has no control over either. The owner heard
samples of four voices, then a whole video, and chose Aiden, after one
correction: less acting, no shouting.

1. **Qwen3-TTS 1.7B CustomVoice** (Apache-2.0, speaker `aiden`) speaks each
   line with a direction in words. Kokoro stays the default engine and the
   only one on `linux-cpu`.
2. **Through `mlx-audio` 0.6.13** (MIT), a new direct dependency of a Python
   environment of its own (`apps/worker/directed`). MLX is what makes the
   model fast enough on the Mac: about 0.8 s per second of audio, so four
   takes of each line cost about 3 min per 60 s. It is installed from wheels
   only, without torch; the model is pinned to one commit and read offline.
3. **Several takes and a pick, not one take.** The engine varies: some takes
   say a wrong word ("$12,250" for "$1,250"), act too much or come out flat.
   whisper.cpp, the pitch and the length, all measured, choose; a line without
   a good take is spoken again, up to twice. Numbers go in as words, because
   the model reads digits flatter.
4. **Its own polish.** The common chain cut every pause to 0.2 s and evened
   out the loudness; the owner heard it as "too steady". A directed voice
   keeps its acting: the script's pauses, a gentle compressor, no `loudnorm`.
5. **Only Aiden.** The model has other speakers; each one is the owner's to
   hear first.

Alternatives heard or measured: Chatterbox at a higher expressiveness, and
Kokoro's voice converted over Aiden's acting (both flatter); paid voices are
excluded by C-BUD.

**Consequence:** a second voice that production cannot run on `linux-cpu`. The
"production gap" below now covers it too.

## Alternatives

- **Chatterbox for everything:** one engine, but 35–60× slower than Kokoro
  for stock voices, and it does not fit `linux-cpu`.
- **A paid TTS API:** excluded by PRD C-COST.
- **MLX ports of the engines:** not measured for Kokoro and Chatterbox; the
  directed voice uses MLX (V12-21).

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
