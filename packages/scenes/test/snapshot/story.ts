import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundle } from "@remotion/bundler";
import { renderStill, selectComposition } from "@remotion/renderer";
import { beforeAll, describe, expect, test } from "vitest";
import { refOf, SCENES } from "../../src/index.js";
import { decodePng, diffRatio } from "../png.js";
import { OUTFIT_IDS, POSE_IDS, RICH_IDS } from "./poses.js";
import { LOOK_IDS, WIDE_IDS } from "./looks.js";
import { THUMBNAIL_IDS } from "./thumbnails.js";

// TRD TS-3: each scene rendered with renderStill at fixed frames, compared
// with the stored PNG in test/__snapshots__ within a pixel-diff tolerance.
//
// The reference platform is the CI runner (Linux, Remotion's headless-shell):
// macOS rasterises glyphs differently, enough to move text edges by more than
// any useful tolerance. So the comparison runs on Linux only; from a Mac, run
// `npm run test:snapshots -w @media/scenes` (the same Ubuntu image, in Docker).
// UPDATE_SNAPSHOTS=1 rewrites the PNGs: say why in the PR.

const HERE = new URL("..", import.meta.url).pathname;
const SNAPSHOTS = join(HERE, "__snapshots__");
const UPDATE = process.env.UPDATE_SNAPSHOTS === "1";
/** Share of pixels allowed to differ; rendering on the reference platform is deterministic. */
const MAX_DIFF_RATIO = 0.001;

/** The scenes from before the looks, which make room for a presenter themselves. */
const STAGED = [
  ...["title-card", "kinetic-text", "big-number", "bullet-list"],
  ...["code-snippet", "compare-split", "icon-callout", "cta-end"],
  ...["terminal", "logo-callout"],
].map((key) => `${key}-v1`);

const cases = [
  ...SCENES.flatMap((s) => {
    const settled = Math.round((s.minMs / 1000) * 30) - 1;
    const id = `${s.key}-v${s.version}`;
    const file = refOf(s).replace("@", "-v");
    return [
      ...[8, settled].map((frame) => ({
        id,
        file: `${file}-f${frame}`,
        frame,
      })),
      // V11-02e: settled, in the area above a presenter. The scenes of a look
      // play in a window there instead (V12-28): see LOOK_IDS.
      ...(!STAGED.includes(id)
        ? []
        : [
            {
              id: `${id}-presenter`,
              file: `${file}-presenter-f${settled}`,
              frame: settled,
            },
          ]),
    ];
  }),
  // V11-02g: whole frames with headline captions, mid-phrase.
  ...["headline-v1", "headline-v1-presenter"].map((id) => ({
    id,
    file: `${id}-f30`,
    frame: 30,
  })),
  // V12-25: whole frames of a video with a look, on each of its sides.
  // V12-96: captions that shrink beside the platforms' buttons.
  ...[...LOOK_IDS, ...WIDE_IDS].map((id) => ({
    id,
    file: `${id}-f40`,
    frame: 40,
  })),
  // V11-02f, V12-09: the presenter's poses, expressions and outfits, settled (500 ms in).
  ...[...POSE_IDS, ...RICH_IDS, ...OUTFIT_IDS].map((id) => ({
    id,
    file: `${id}-f15`,
    frame: 15,
  })),
  // V12-100: each thumbnail layout, with short words and with long ones.
  ...THUMBNAIL_IDS.map((id) => ({ id, file: id, frame: 0 })),
];

/** How many files share the snapshots: `snapshots-1.test.ts` and so on, to run at the same time. */
export const PARTS = 4;

/** One part of the snapshots: every fourth of them, so each is in exactly one file. */
export const itsSnapshots = (part: number) =>
  describe.runIf(process.platform === "linux")(
    `scene snapshots (TS-3), ${part} of ${PARTS}`,
    () => {
      let serveUrl: string;
      beforeAll(async () => {
        serveUrl = await bundle({
          entryPoint: join(HERE, "snapshot/root.tsx"),
          outDir: join(tmpdir(), `media-scenes-bundle-${part}-${process.pid}`),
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

      test.each(cases.filter((_, i) => i % PARTS === part - 1))(
        "$file matches its snapshot",
        async ({ id, file: name, frame }) => {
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
          const file = join(SNAPSHOTS, `${name}.png`);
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
          expect(ratio, `${name}: share of changed pixels`).toBeLessThanOrEqual(
            MAX_DIFF_RATIO,
          );
        },
        120_000,
      );

      // The two below measure real letters; once is enough.
      if (part !== 1) return;

      /** The frame of a scene at half size, and whether a column of it holds pixels of a kind. */
      async function columns(
        id: string,
        frame: number,
        props: object,
        [top, bottom]: readonly [number, number],
        kind: (r: number, g: number, b: number) => boolean,
      ): Promise<boolean[]> {
        const defaults = SCENES.find((s) => `${s.key}-v${s.version}` === id)!;
        const inputProps = { ...(defaults.defaultProps as object), ...props };
        const composition = await selectComposition({
          serveUrl,
          id,
          inputProps,
          logLevel: "error",
        });
        const { buffer } = await renderStill({
          composition,
          serveUrl,
          inputProps,
          frame,
          imageFormat: "png",
          scale: 0.5,
          logLevel: "error",
          timeoutInMilliseconds: 60_000,
        });
        const { width, data } = decodePng(buffer!);
        return Array.from({ length: width }, (_, x) => {
          for (let y = top / 2; y < bottom / 2; y += 1) {
            const o = (y * width + x) * 4;
            if (kind(data[o]!, data[o + 1]!, data[o + 2]!)) return true;
          }
          return false;
        });
      }

      // V12-44: the real letters, not our estimate of them. The margins are 64 px.
      test.each([
        ["111111", "count"],
        ["1,111,111", "count"],
        ["38,100", "count"],
        ["$1,234,567", "slam"],
      ])(
        "the number %s, %s, ends inside the margins",
        async (value, style) => {
          const accent = await columns(
            "big-number-v4",
            175,
            { value, style, unit: null, line: null, source: null },
            [500, 1200],
            (r, _g, b) => b - r > 90,
          );
          expect(accent.indexOf(true)).toBeGreaterThanOrEqual(60 / 2);
          expect(accent.lastIndexOf(true)).toBeLessThanOrEqual(1020 / 2);
          // And it is still a big number.
          expect(
            accent.lastIndexOf(true) - accent.indexOf(true),
          ).toBeGreaterThan(700 / 2);
        },
        60_000,
      );

      test.each(["bars", "circles"])(
        "a name of one long word stays in its column under %s",
        async (style) => {
          const items = [1, 2, 3, 9].map((amount) => ({
            ...{ name: "UK MICROELECTRONICS", value: "9 m", amount },
            ...{ on: null, visual: null },
          }));
          const ink = await columns(
            "size-comparison-v3",
            200,
            { items, style, source: null },
            [1292, 1400],
            (r, g, b) => r + g + b < 300,
          );
          expect(ink.indexOf(true)).toBeGreaterThan(30 / 2);
          expect(ink.lastIndexOf(true)).toBeLessThan(1050 / 2);
          // Four names, with free columns between them.
          const gaps = ink
            .join("")
            .replaceAll("true", "x")
            .replaceAll("false", " ")
            .trim()
            .split(/ {6,}/);
          expect(gaps).toHaveLength(4);
        },
        60_000,
      );
    },
  );
