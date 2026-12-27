import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundle } from "@remotion/bundler";
import { renderStill, selectComposition } from "@remotion/renderer";
import { BUTTONS_FROM, safeZoneFor } from "@media/schema";
import { beforeAll, describe, expect, test } from "vitest";
import { currentScenes, refOf } from "../src/index.js";
import type { Line } from "./clear/lines.js";
import { samplesOf } from "./clear/samples.js";

// V12-98 (TRD §8, FR-RD-3): what a scene writes stays clear of what Instagram
// and YouTube Shorts cut off or cover. A real browser lays out every scene a
// new video can use, with its example, short texts, long texts and one long
// word, in each of its styles, over its whole time, with and without a
// presenter. A new scene is measured without being added here.

const HERE = new URL(".", import.meta.url).pathname;
const MARK = "@@clear ";
/** Pages that measure side by side. */
const PAGES = 4;
/** A slant or the hand of the camera moves a line by a few px. */
const LEEWAY = 4;
/** YouTube's own buttons end here; the margin of 260 is the captions' (TRD §8). */
const TOP = 216;

const zone = safeZoneFor([]);
interface Moment {
  id: string;
  frame: number;
  lines: Line[];
}

/** How far a line is past the margins, in px, and where. */
function past(line: Line): { px: number; where: string } {
  const right =
    line.bottom > BUTTONS_FROM ? 1080 - zone.right : 1080 - zone.left;
  const all = [
    { px: zone.left - line.left, where: "left" },
    {
      px: line.right - right,
      where: line.bottom > BUTTONS_FROM ? "under the buttons" : "right",
    },
    { px: TOP - line.top, where: "top" },
    { px: line.bottom - (1920 - zone.bottom), where: "bottom" },
  ];
  return all.reduce((worst, one) => (one.px > worst.px ? one : worst));
}

const scenes = currentScenes();
const samples = scenes.flatMap(samplesOf);
const moments: Moment[] = [];

describe("what a scene writes is clear of the platforms' cuts and buttons", () => {
  beforeAll(async () => {
    const serveUrl = await bundle({
      entryPoint: join(HERE, "clear/root.tsx"),
      outDir: join(tmpdir(), `media-scenes-clear-${process.pid}`),
      onProgress: () => undefined,
      webpackOverride: (config) => ({
        ...config,
        resolve: {
          ...config.resolve,
          extensionAlias: { ".js": [".ts", ".tsx", ".js"] },
          conditionNames: ["source", "import", "browser", "default"],
        },
      }),
    });
    await Promise.all(
      Array.from({ length: PAGES }, async (_, page) => {
        const inputProps = {
          samples: samples.filter((_s, i) => i % PAGES === page),
        };
        const composition = await selectComposition({
          serveUrl,
          id: "clear",
          inputProps,
          logLevel: "error",
        });
        await renderStill({
          composition,
          serveUrl,
          inputProps,
          scale: 0.1,
          logLevel: "error",
          timeoutInMilliseconds: 280_000,
          onBrowserLog: ({ text }) => {
            if (text.startsWith(MARK))
              moments.push(JSON.parse(text.slice(MARK.length)) as Moment);
          },
        });
      }),
    );
  }, 300_000);

  test.each(scenes.map(refOf))("%s", (ref) => {
    const mine = samples.filter((s) => s.scene === ref);
    const worst = mine.flatMap(({ id }) => {
      const seen = moments.filter((m) => m.id === id);
      expect(seen.length, `${id} was measured`).toBeGreaterThan(1);
      const [first] = seen
        .flatMap((m) =>
          m.lines.map((line) => ({ line, frame: m.frame, ...past(line) })),
        )
        .sort((a, b) => b.px - a.px);
      return first && first.px > LEEWAY
        ? [
            `${id}, frame ${first.frame}: "${first.line.text}" ${first.px} px ${first.where}`,
          ]
        : [];
    });
    expect(worst.join("\n")).toBe("");
  });
});
