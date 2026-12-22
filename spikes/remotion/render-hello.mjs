// Renders the Hello composition and prints one JSON line with the timings.
// usage: node render-hello.mjs [out.mp4]
import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition } from "@remotion/renderer";
import { cpus } from "node:os";
import path from "node:path";

const out = process.argv[2] ?? path.resolve("out/hello.mp4");
// Finding (P0-01): Remotion's default "headless-shell" never fires
// requestAnimationFrame on macOS 27, so the root component never loads.
// Chrome for Testing works; Linux keeps the default.
const chromeMode =
  process.env.REMOTION_CHROME_MODE ??
  (process.platform === "darwin" ? "chrome-for-testing" : "headless-shell");
const t0 = Date.now();
const serveUrl = await bundle({ entryPoint: path.resolve("src/index.jsx") });
const composition = await selectComposition({
  serveUrl,
  id: "Hello",
  chromeMode,
});
const t1 = Date.now();
await renderMedia({
  composition,
  serveUrl,
  codec: "h264",
  outputLocation: out,
  pixelFormat: "yuv420p",
  chromeMode,
});
const t2 = Date.now();
console.log(
  JSON.stringify({
    out,
    runtime: process.env.WORKER_RUNTIME ?? "macos-gpu",
    chromeMode,
    cpus: cpus().length,
    bundleMs: t1 - t0,
    renderMs: t2 - t1,
    frames: composition.durationInFrames,
  }),
);
