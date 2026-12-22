// T4 (TRD §12): render the 60 s storyboard, then check the MP4 against TRD §8.
// usage: node render-t4.mjs [storyboard.json] [out.mp4]
import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition } from "@remotion/renderer";
import { execFileSync } from "node:child_process";
import { readFileSync, renameSync } from "node:fs";
import { cpus } from "node:os";
import path from "node:path";

const sbFile = process.argv[2] ?? "fixtures/storyboard.json";
const out = path.resolve(process.argv[3] ?? "../out/t4.mp4");
const storyboard = JSON.parse(readFileSync(sbFile, "utf8"));
const runtime = process.env.WORKER_RUNTIME ?? "macos-gpu";
// spikes/README.md finding 1: headless-shell hangs on macOS 27.
const chromeMode =
  process.env.REMOTION_CHROME_MODE ??
  (process.platform === "darwin" ? "chrome-for-testing" : "headless-shell");
const concurrency = process.env.T4_CONCURRENCY
  ? Number(process.env.T4_CONCURRENCY)
  : null;
const frameRange = process.env.T4_FRAMES
  ? process.env.T4_FRAMES.split("-").map(Number)
  : null; // debugging only

// Peak memory of this process tree (node + Chrome + FFmpeg), sampled every 500 ms (macOS).
let peakTreeBytes = 0;
const sampler = setInterval(() => {
  if (process.platform !== "darwin") return;
  try {
    const rows = execFileSync("ps", ["-A", "-o", "pid=,ppid=,rss="], {
      encoding: "utf8",
    })
      .trim()
      .split("\n")
      .map((l) => l.trim().split(/\s+/).map(Number));
    const kids = new Map();
    for (const [pid, ppid] of rows)
      kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
    const rss = new Map(rows.map(([pid, , r]) => [pid, r]));
    let total = 0;
    const stack = [process.pid];
    while (stack.length) {
      const p = stack.pop();
      total += rss.get(p) ?? 0;
      stack.push(...(kids.get(p) ?? []));
    }
    peakTreeBytes = Math.max(peakTreeBytes, total * 1024);
  } catch {
    /* ignore */
  }
}, 500);

const t0 = Date.now();
const serveUrl = await bundle({
  entryPoint: path.resolve("src/index.jsx"),
  publicDir: path.resolve("public"),
});
const inputProps = { storyboard };
const composition = await selectComposition({
  serveUrl,
  id: "Storyboard",
  inputProps,
  chromeMode,
});
const t1 = Date.now();
const tmp = out.replace(/\.mp4$/, ".raw.mp4");
await renderMedia({
  composition,
  serveUrl,
  inputProps,
  chromeMode,
  codec: "h264",
  audioCodec: "aac",
  pixelFormat: "yuv420p",
  outputLocation: tmp,
  crf: 18,
  x264Preset: "medium",
  colorSpace: "bt709",
  timeoutInMilliseconds: 120_000,
  ...(concurrency ? { concurrency } : {}),
  ...(frameRange ? { frameRange } : {}),
});
const t2 = Date.now();
// TRD §8: +faststart, AAC 48 kHz stereo, BT.709 limited range.
execFileSync("ffmpeg", [
  "-loglevel",
  "error",
  "-y",
  "-i",
  tmp,
  "-c:v",
  "copy",
  "-c:a",
  "aac",
  "-b:a",
  "192k",
  "-ar",
  "48000",
  "-ac",
  "2",
  "-movflags",
  "+faststart",
  out,
]);
const t3 = Date.now();
clearInterval(sampler);

const probe = JSON.parse(
  execFileSync(
    "ffprobe",
    ["-v", "error", "-show_streams", "-show_format", "-of", "json", out],
    { encoding: "utf8" },
  ),
);
const v = probe.streams.find((s) => s.codec_type === "video");
const a = probe.streams.find((s) => s.codec_type === "audio");
const ebuLog = execFileSync(
  "sh",
  [
    "-c",
    `ffmpeg -hide_banner -nostats -i "${out}" -af ebur128=peak=true -f null - 2>&1`,
  ],
  { encoding: "utf8" },
);
const ebur = (re) => {
  const m = ebuLog.split("Summary:")[1]?.match(re);
  return m ? Number(m[1]) : null;
};
const integrated = ebur(/I:\s+(-?[\d.]+) LUFS/);
const truePeak = ebur(/Peak:\s+(-?[\d.]+) dBFS/);
const moovFirst =
  execFileSync("sh", ["-c", `head -c 4096 "${out}" | grep -c moov || true`], {
    encoding: "utf8",
  }).trim() !== "0";
const checks = {
  "1080x1920": v.width === 1080 && v.height === 1920,
  "30fps": v.r_frame_rate === "30/1",
  "h264 yuv420p": v.codec_name === "h264" && v.pix_fmt === "yuv420p",
  faststart: moovFirst,
  "aac 48k stereo":
    a?.codec_name === "aac" && a?.sample_rate === "48000" && a?.channels === 2,
  "-14 LUFS ±1": integrated !== null && Math.abs(integrated + 14) <= 1,
  "true peak ≤ -1 dBTP": truePeak !== null && truePeak <= -1,
  "duration 60 s": Math.abs(Number(probe.format.duration) - 60) < 0.1,
};
console.log(
  JSON.stringify({
    runtime,
    chromeMode,
    cpus: cpus().length,
    concurrency: concurrency ?? "default",
    bundleMs: t1 - t0,
    renderMs: t2 - t1,
    remuxMs: t3 - t2,
    totalMs: t3 - t0,
    peakTreeBytes: process.platform === "darwin" ? peakTreeBytes : null,
    frames: composition.durationInFrames,
    pixFmt: v.pix_fmt,
    integratedLufs: integrated,
    truePeakDb: truePeak,
    bytes: Number(probe.format.size),
    checks,
    pass: Object.values(checks).every(Boolean),
  }),
);
renameSync(tmp, tmp.replace(/\.raw\.mp4$/, ".raw.keep.mp4"));
