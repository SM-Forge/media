import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundle } from "@remotion/bundler";
import { renderStill, selectComposition } from "@remotion/renderer";
import { beforeAll, describe, expect, test } from "vitest";
import { refOf, SCENES } from "../src/index.js";
import { decodePng, diffRatio } from "./png.js";

// TRD TS-3: each scene rendered with renderStill at fixed frames, compared
// with the stored PNG in test/__snapshots__ within a pixel-diff tolerance.
// UPDATE_SNAPSHOTS=1 rewrites them: say why in the PR.

const HERE = new URL(".", import.meta.url).pathname;
const SNAPSHOTS = join(HERE, "__snapshots__");
const UPDATE = process.env.UPDATE_SNAPSHOTS === "1";
/** Pixels may differ by anti-aliasing across machines; a layout change moves far more. */
const MAX_DIFF_RATIO = 0.01;
// macOS 27: headless-shell hangs (Phase 0 finding); Chrome for Testing works.
const chromeMode =
  process.platform === "darwin" ? "chrome-for-testing" : "headless-shell";

let serveUrl: string;
beforeAll(async () => {
  serveUrl = await bundle({
    entryPoint: join(HERE, "snapshot/root.tsx"),
    outDir: join(tmpdir(), `media-scenes-bundle-${process.pid}`),
    onProgress: () => undefined,
    // Same resolution as TypeScript: `.js` imports name `.ts(x)` sources, and
    // workspace packages resolve to their sources (the "source" condition).
    webpackOverride: (config) => ({
      ...config,
      resolve: {
        ...config.resolve,
        extensionAlias: { ".js": [".ts", ".tsx", ".js"] },
        conditionNames: ["source", "import", "browser", "default"],
      },
    }),
  });
}, 240_000);

const cases = SCENES.flatMap((s) => {
  const settled = Math.round((s.minMs / 1000) * 30) - 1;
  return [8, settled].map((frame) => [refOf(s), s, frame] as const);
});

describe.each(cases)("%s at frame %i", (ref, s, frame) => {
  test("matches its snapshot", async () => {
    const id = `${s.key}-v${s.version}`;
    const composition = await selectComposition({
      serveUrl,
      id,
      chromeMode,
      logLevel: "error",
    });
    const { buffer } = await renderStill({
      composition,
      serveUrl,
      frame,
      imageFormat: "png",
      scale: 0.5, // 540 × 960: enough to catch layout changes, small in Git
      chromeMode,
      logLevel: "error",
      timeoutInMilliseconds: 60_000,
    });
    const file = join(SNAPSHOTS, `${ref.replace("@", "-v")}-f${frame}.png`);
    if (UPDATE) {
      mkdirSync(SNAPSHOTS, { recursive: true });
      writeFileSync(file, buffer!);
      return;
    }
    expect(existsSync(file), `missing snapshot ${file}`).toBe(true);
    const ratio = diffRatio(decodePng(buffer!), decodePng(readFileSync(file)));
    if (ratio > MAX_DIFF_RATIO)
      writeFileSync(file.replace(/\.png$/, ".actual.png"), buffer!);
    expect(
      ratio,
      `${ref} frame ${frame}: share of changed pixels`,
    ).toBeLessThanOrEqual(MAX_DIFF_RATIO);
  }, 120_000);
});
