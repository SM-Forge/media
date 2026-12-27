// @vitest-environment jsdom
import {
  CAPTION_STYLES,
  safeZoneFor,
  type CaptionWord,
  type Storyboard,
} from "@media/schema";
import { Thumbnail } from "@remotion/player";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test } from "vitest";
import {
  ACCENT_SERIF,
  DEFAULT_BRAND_KIT,
  FULL_LAYOUT,
  headlineAt,
  headlineFontSize,
  headlinePhrases,
  layoutFor,
  sectionLabel,
  StoryboardVideo,
  storyboardFrames,
} from "../src/index.js";

// V11-02g: the headline caption style (the owner's reference on #44): the
// phrase at the top, word by word, the words still to come greyed out, the
// highlighted words in an italic serif, under a section label.

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const word = (
  text: string,
  startMs: number,
  endMs: number,
  highlight = false,
): CaptionWord => ({ text, startMs, endMs, highlight });
const WORDS = [
  word("Apps", 0, 300),
  word("feel", 300, 600),
  word("slow.", 600, 1000, true),
  word("Fix", 1200, 1500),
  word("it:", 1500, 1800),
  word("cache", 1800, 2200, true),
  word("answers.", 2200, 2800),
];
const SECTIONS = [
  { kind: "hook", startMs: 0 },
  { kind: "point", startMs: 1200 },
] as const;

const storyboard = (language: "en" | "fr" = "en"): Storyboard => ({
  schemaVersion: 1,
  channelId: "6f1c1b7e-0000-4000-8000-0000000000c1",
  language,
  width: 1080,
  height: 1920,
  fps: 30,
  audio: { assetId: "6f1c1b7e-0000-4000-8000-0000000000a1", durationMs: 3000 },
  captions: { style: "headline", words: WORDS, sections: [...SECTIONS] },
  scenes: [
    {
      id: "s1",
      scene: "title-card@1",
      startMs: 0,
      endMs: 3000,
      props: { title: "Faster apps", subtitle: null },
    },
  ],
});

let container: HTMLDivElement | undefined;
afterEach(() => {
  container?.remove();
  container = undefined;
});

async function frame(sb: Storyboard, at: number): Promise<HTMLElement> {
  container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <Thumbnail
        component={StoryboardVideo}
        compositionWidth={1080}
        compositionHeight={1920}
        durationInFrames={storyboardFrames(sb)}
        fps={30}
        frameToDisplay={at}
        inputProps={{
          storyboard: sb,
          brandKit: DEFAULT_BRAND_KIT,
          audioSrc: null,
          zone: safeZoneFor(["instagram", "tiktok"]),
        }}
      />,
    );
  });
  return container;
}

describe("headline phrases, labels and size", () => {
  test("a phrase ends on . ! ? or :, or after the style's word count", () => {
    expect(headlinePhrases(WORDS, 12)).toEqual([
      [0, 3],
      [3, 5],
      [5, 7],
    ]);
    expect(headlinePhrases(WORDS, 2)).toEqual([
      [0, 2],
      [2, 3],
      [3, 5],
      [5, 7],
    ]);
    expect(CAPTION_STYLES.headline).toMatchObject({ position: "top" });
  });

  test("the phrase being spoken, and how many of its words are said", () => {
    expect(headlineAt(WORDS, 400, 12)).toEqual({ from: 0, to: 3, said: 2 });
    // Between phrases, the last one stays, all said.
    expect(headlineAt(WORDS, 1100, 12)).toEqual({ from: 0, to: 3, said: 3 });
    expect(headlineAt([], 400, 12)).toBeUndefined();
  });

  test("the section label, in the video's language", () => {
    expect(sectionLabel([...SECTIONS], 500, "en")).toBe("// 01 — hook");
    expect(sectionLabel([...SECTIONS], 1300, "fr")).toBe("// 02 — point");
    expect(sectionLabel([{ kind: "cta", startMs: 0 }], 0, "fr")).toBe(
      "// 01 — à vous",
    );
    expect(sectionLabel([], 0, "en")).toBeUndefined();
  });

  test("the size shrinks until the phrase fits three lines", () => {
    expect(headlineFontSize(["Short."], 840)).toBe(68);
    expect(
      headlineFontSize(["word"].concat(Array(30).fill("longer")), 840),
    ).toBe(44);
  });

  test("the scenes make room: the top band, the presenter, or both", () => {
    expect(layoutFor({ presenter: false, headline: false })).toBe(FULL_LAYOUT);
    const top = layoutFor({ presenter: false, headline: true });
    expect(top).toMatchObject({ top: 560, bottom: 420 });
    expect(top.scale).toBeCloseTo(940 / 1140, 5);
    const both = layoutFor({ presenter: true, headline: true });
    expect(both).toMatchObject({ top: 560, bottom: 680 });
    expect(both.scale).toBeLessThan(top.scale);
  });
});

describe("headline captions in a storyboard", () => {
  test("at the top: the label, the said words, the rest greyed, the accent in the serif", async () => {
    const el = await frame(storyboard(), 12); // 400 ms: "feel"
    const zone = el.querySelector<HTMLElement>(
      '[data-caption-style="headline"]',
    )!;
    expect(zone.style.padding).toBe("260px 195px 0px 120px");
    expect(el.querySelector("[data-section-label]")!.textContent).toBe(
      "// 01 — hook",
    );
    const spans = [...zone.querySelectorAll<HTMLElement>("[data-said]")];
    expect(spans.map((s) => [s.textContent?.trim(), s.dataset.said])).toEqual([
      ["Apps", "true"],
      ["feel", "true"],
      ["slow.", "false"],
    ]);
    expect(spans[2]!.style.fontFamily).toContain(ACCENT_SERIF);
    expect(spans[2]!.style.fontStyle).toBe("italic");
    expect(spans[2]!.style.opacity).toBe("0.45");
    // The scene is scaled into the area under the band.
    expect(el.querySelector("[data-content-box]")).not.toBeNull();
  });

  test("the next phrase and section; French labels", async () => {
    const el = await frame(storyboard("fr"), 60); // 2000 ms: "cache"
    expect(el.querySelector("[data-section-label]")!.textContent).toBe(
      "// 02 — point",
    );
    const spans = [...el.querySelectorAll<HTMLElement>("[data-said]")];
    expect(spans.map((s) => s.textContent?.trim())).toEqual([
      "cache",
      "answers.",
    ]);
    expect(spans[0]!.style.color).not.toBe("");
  });
});
