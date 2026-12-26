# The worker's render on Linux, on the same Mac (V12-42)

Is a Linux container faster than macOS for the final? In Phase 0 it was
(`docs/phase0/T4.md`: 64 s against 169 s), with several tabs per browser. This
repeats it with today's scenes and the worker's own `remotionRender`: four
browsers, one tab each, the same film (59 s, 18 scenes) from the same local files.

```bash
npm run build                                       # from the repo root
node spikes/render-linux/fetch.mjs video.json film  # video.json: GET /api/videos/:id
(cd spikes/render-linux && node render.mjs ../../film out.mp4 3)     # macOS
colima start --profile render-test --cpu 8 --memory 10 --activate=false
sh spikes/render-linux/build.sh colima-render-test                   # Linux
docker --context colima-render-test create --name film --shm-size 2g \
  media-render-linux node /spike/render.mjs /film /tmp/out.mp4 3
docker --context colima-render-test cp film film:/film
docker --context colima-render-test start -a film
```

| 2026-12-26, Apple M5 without a fan    | Seconds            |
| ------------------------------------- | ------------------ |
| macOS, after a rest, five in a row    | 39, 42, 47, 59, 59 |
| macOS, right after the Linux runs     | 69, 69, 71         |
| Linux, 8 cores, 10 GB, three in a row | 105, 130, 132      |

**Verdict: stay on macOS.** Linux had to be 30 % faster; it is about twice as
slow, also in its first run. The pictures look the same (SSIM 0.994 at half size).
