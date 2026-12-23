# Phase 0 report (P0-05)

```yaml
task: P0-05 (#13)
date: 2026-12-22
verdict: every objective gate PASSES; no change to the architecture
```

Phase 0 checked, before the build, that the three risky parts of the
pipeline work on the owner's hardware with free tools: agents writing valid
storyboards (T5), rendering a reel (T4), and generating speech (T1a). Each
test has its own record in this folder. Tests that need the owner came after
CP-1: [T1/T2](T1-T2.md), the clone (accepted by the owner for now, ADR-M7
final). T3, the avatar's
lip sync, came with v1.1: [T3](T3.md) (sync PASS, look pending). [T6](T6.md),
the worker as `media-worker` under launchd with the GPU: PASS.

## Objective gates

| Test                       | Gate (TRD §12)                                                       | Result                                                                         | Verdict  |
| -------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------ | -------- |
| [T5](T5.md) agents         | ≥ 9/10 valid on the first or second try; usage fits Pro and Plus     | claude 10/10 (9 first try), codex 10/10; 0 usage-limit hits in 41 calls        | **PASS** |
| [T4](T4.md) render         | ≤ 10 min on `linux-cpu`, recorded on both runtimes; no out-of-memory | 60 s reel in 69.5 s on `linux-cpu` (1.2 GB), 171 s on the Mac; §8 checks green | **PASS** |
| [T1a](T1a.md) stock voices | ≤ 5 min per 60 s of audio on `macos-gpu`; recorded on `linux-cpu`    | Kokoro 4.9 s (EN) / 5.3 s (FR) on the Mac, 18 s on `linux-cpu`                 | **PASS** |

## Engine shortlist (draft ADR-M7)

[ADR-M7 (draft)](../adr/0007-voice-stack.md):

- **Kokoro** for library voices, on every runtime.
- **Chatterbox** as the candidate for the owner's clone, on `macos-gpu` only.
- **OpenVoice v2** is dropped: it does not run on macOS 27, and it pulls in
  the `openai` SDK.

The final decision came after T1/T2 with the owner's own voice (V1-27,
[T1/T2](T1-T2.md)): approach B for English, the respelled clone for French.

## NFR-2 and NFR-3, measured values

| NFR   | Budget                                       | `macos-gpu`                                  | `linux-cpu`                      |
| ----- | -------------------------------------------- | -------------------------------------------- | -------------------------------- |
| NFR-2 | Final render of a 60 s video ≤ 10 min        | 171 s (measured, T4)                         | 69.5 s (measured, T4)            |
| NFR-3 | Topic → publish pack in global auto ≤ 60 min | ≈ 16 min worst case, with a clone (estimate) | ≈ 10 min, with Kokoro (estimate) |

The NFR-3 estimate adds up the parts that were measured:

- agent steps: about 4 calls of about 20 s (T5), budgeted at 5 min with
  retries and research;
- voice: Kokoro 5–18 s, or a Chatterbox clone at 3–5 min (T1a);
- the polish chain and whisper.cpp, budgeted at 2 min (not timed);
- the render (T4);
- the publish pack, under 1 min.

The first end-to-end auto run measures it for real.

## Production gap

- **Render and library voices:** `linux-cpu` is enough, with a wide margin.
  The render uses 1.2 GB; Kokoro uses at most 4.2 GB including page cache. So
  the ~6Gi worker limit (TRD §10.3) holds for them.
- **The owner's clone:** it does not fit `linux-cpu`. Chatterbox needs
  7 min per 60 s and reaches the 6 GB cap. Clone jobs need a GPU. The
  production stage either keeps them on the Mac or adds a GPU option; that
  choice is made at that stage (TRD §12).
- **Not measured yet:** amd64 (production) instead of arm64 (this
  container); the homelab VM itself (PR-05).

## Findings carried into tasks

| Finding                                                                                     | Task                |
| ------------------------------------------------------------------------------------------- | ------------------- |
| Use the CLIs' structured-output flags; Zod plus one retry with the errors                   | V1-08 (done), V1-16 |
| macOS 27: Remotion needs Chrome for Testing, a frame timeout and a retry; set `bt709`       | V1-20               |
| Captions overflow the frame on long words                                                   | V1-19               |
| Pin the Python voice stacks (torch 2.15.0 for Kokoro, `setuptools<81`, CPU wheels on Linux) | V1-17               |
| Chatterbox: sentence by sentence; French is borderline on the Mac                           | V1-17, V1-27        |

## Not decided here

- FR-VO-4 (❓ OWNER): clone or native English delivery on `en` channels.
  This comes after T1/T2.
- ADR-M1's commercial-use terms (⏳): unchanged by Phase 0.
