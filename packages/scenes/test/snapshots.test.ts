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
//
// The reference platform is the CI runner (Linux, Remotion's headless-shell):
// macOS rasterises glyphs differently, enough to move text edges by more than
// any useful tolerance. So the comparison runs on Linux only; from a Mac, run
// `npm run test:snapshots -w @media/scenes` (the same Ubuntu image, in Docker).
// UPDATE_SNAPSHOTS=1 rewrites the PNGs: say why in the PR.

const HERE = new URL(".", import.meta.url).pathname;
const SNAPSHOTS = join(HERE, "__snapshots__");
const UPDATE = process.env.UPDATE_SNAPSHOTS === "1";
/** Share of pixels allowed to differ; rendering on the reference platform is deterministic. */
const MAX_DIFF_RATIO = 0.001;

const cases = SCENES.flatMap((s) => {
  const settled = Math.round((s.minMs / 1000) * 30) - 1;
  return [
    ...[8, settled].map((frame) => ({
      ref: refOf(s),
      scene: s,
      frame,
      presenter: false,
    })),
    // V11-02e: settled, in the area above a presenter (not for avatar scenes).
    ...(s.requires === "avatar"
      ? []
      : [{ ref: refOf(s), scene: s, frame: settled, presenter: true }]),
  ];
});

describe.runIf(process.platform === "linux")("scene snapshots (TS-3)", () => {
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

  test.each(cases)(
    "$ref at frame $frame (presenter: $presenter) matches its snapshot",
    async ({ ref, scene, frame, presenter }) => {
      const id = `${scene.key}-v${scene.version}${presenter ? "-presenter" : ""}`;
      const composition = await selectComposition({
        serveUrl,
        id,
        logLevel: "error",
      });
      const { buffer } = await renderStill({
        composition,
        serveUrl,
        frame,
        imageFormat: "png",
        scale: 0.5, // 540 × 960: enough to catch layout changes, small in Git
        logLevel: "error",
        timeoutInMilliseconds: 60_000,
      });
      const file = join(
        SNAPSHOTS,
        `${ref.replace("@", "-v")}${presenter ? "-presenter" : ""}-f${frame}.png`,
      );
      if (UPDATE) {
        mkdirSync(SNAPSHOTS, { recursive: true });
        writeFileSync(file, buffer!);
        return;
      }
      expect(existsSync(file), `missing snapshot ${file}`).toBe(true);
      const ratio = diffRatio(
        decodePng(buffer!),
        decodePng(readFileSync(file)),
      );
      if (ratio > MAX_DIFF_RATIO)
        writeFileSync(file.replace(/\.png$/, ".actual.png"), buffer!);
      expect(
        ratio,
        `${ref} frame ${frame}: share of changed pixels`,
      ).toBeLessThanOrEqual(MAX_DIFF_RATIO);
    },
    120_000,
  );
});
