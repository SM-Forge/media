# Final render fixtures (V1-20)

Recorded from one real final job on `macos-gpu` (2026-12-22):

- **Input:** the V1-16 plan, composed with the V1-17 whisper timings over a stand-in tone take polished to −14 LUFS.
- **Render:** Remotion 4.0.551 with Chrome for Testing, from the prebuilt bundle (`packages/scenes/render`).
- **Remux:** FFmpeg `+faststart`, AAC 48 kHz stereo.

No video or audio is kept.

| File           | What it is                                                                                                                                               |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ffprobe.json` | `ffprobe -show_streams -show_format -of json final.mp4`: 1080×1920, 30/1, H.264 yuv420p, BT.709 (space, primaries, transfer), AAC 48 kHz stereo, 42.18 s |
| `ebur128.txt`  | The `ebur128=peak=true` summary of the MP4: −14.0 LUFS integrated, −10.2 dBTP true peak (a tone, not a voice)                                            |

To record them again: `MEDIA_RENDER_TEST=1 RECORD=<dir> npm run test:render -w @media/worker`. It needs `npm run build -w @media/scenes` first. Then keep the same parts of each file.
