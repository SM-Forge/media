# Voice job fixtures (V1-17)

Recorded from one real run of the voice job on `macos-gpu` (2026-12-22):
Kokoro-82M `af_heart` reading `script/en-script`, the polish chain with
FFmpeg 9.0, then whisper.cpp 1.9.6 with `ggml-small`. No audio is kept:
the repository never holds voice recordings (TRD TC-2).

| File                 | What it is                                                                                                                                                                          |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `loudnorm-pass1.txt` | The end of the first FFmpeg pass's stderr: the `loudnorm` measurement block                                                                                                         |
| `measure.txt`        | The measurement run's stderr: the `silencedetect` lines at −40 dB and the `ebur128` summary (−14.3 LUFS, −1.5 dBTP)                                                                 |
| `whisper-en.json`    | `whisper-cli -ml 1 -sow -oj` on the take: one word per segment, with offsets in ms; it hears "st" as "sent"                                                                         |
| `rhubarb-en.json`    | Rhubarb Lip Sync 1.14.0 (`-r phonetic -f json`, built from source, V11-02b) on a 5.1 s `af_heart` take of a shorter line (2026-12-23): 28 mouth cues; `soundFile` set to `take.wav` |

The take was 42.1 s, at −14.3 LUFS, with a longest gap of 357 ms; the 140
script words are all timed. To record them again, run the job with the
real tools (`WHISPER_MODEL=… npm run test:voice -w @media/worker` runs it)
and keep the same parts of each tool's output.
