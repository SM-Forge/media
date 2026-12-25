// @vitest-environment jsdom
import {
  LOOK_NAMES,
  type CaptionWord,
  type Storyboard,
  type Visual,
} from "@media/schema";
import { Thumbnail } from "@remotion/player";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test } from "vitest";
import {
  alreadyShown,
  captionGroups,
  contrast,
  countTo,
  cueTime,
  DEFAULT_BRAND_KIT,
  sourceLine,
  StoryboardVideo,
  toneFor,
  transitions,
} from "../src/index.js";

// V12-25: looks, word timing, captions and sources of the scenes that show
// real things.

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

/** Words of 300 ms each, one after the other. */
const say = (text: string, from = 0): CaptionWord[] =>
  text.split(" ").map((w, i) => ({
    text: w,
    startMs: from + i * 300,
    endMs: from + (i + 1) * 300,
    highlight: false,
  }));
const groups = (words: CaptionWord[], cuts?: number[]) =>
  captionGroups(words, cuts).map((g) => g.map((w) => w.text).join(" "));

describe("a look's tones", () => {
  const accents = ["#3d5afe", "#ffc51f", "#101010", "#fafafa", "#2be07b"];
  test.each(
    LOOK_NAMES.flatMap((look) =>
      (["dark", "light"] as const).flatMap((side) =>
        accents.map((accent) => [look, side, accent] as const),
      ),
    ),
  )("%s, %s, with the accent %s, can be read", (look, side, accent) => {
    const tone = toneFor(look, side, { accent });
    expect(tone.side).toBe(side);
    expect(contrast(tone.ink, tone.ground)).toBeGreaterThan(4.5);
    expect(contrast(tone.accent, tone.ground)).toBeGreaterThanOrEqual(3);
    expect(contrast(tone.onAccent, tone.accent)).toBeGreaterThan(3);
    expect(contrast(tone.onCard, tone.card)).toBeGreaterThan(4.5);
  });

  test("bold fills one side with the brand's accent: the light one for a bright colour", () => {
    expect(toneFor("bold", "light", { accent: "#ffc51f" }).ground).toBe(
      "#ffc51f",
    );
    expect(toneFor("bold", "dark", { accent: "#ffc51f" }).ground).not.toBe(
      "#ffc51f",
    );
    expect(toneFor("bold", "dark", { accent: "#3d1fae" }).ground).toBe(
      "#3d1fae",
    );
  });
});

describe("captions of a video with a look", () => {
  test("a group never runs across the end of a sentence or a phrase", () => {
    expect(groups(say("And it stopped. The tank had burst, again."))).toEqual([
      "And it stopped.",
      "The tank had burst,",
      "again.",
    ]);
  });
  test("a group never runs into the next scene", () => {
    expect(groups(say("one two three four five six"), [0, 600])).toEqual([
      "one two",
      "three four five six",
    ]);
  });
  test("they leave when the scene writes the same words large", () => {
    const shown = (text: string, big: string[]) => alreadyShown(say(text), big);
    expect(shown("it pulls away.", ["it pulls away"])).toBe(true);
    // A small word more says nothing on its own.
    expect(shown("and it pulls away.", ["it pulls away"])).toBe(true);
    expect(shown("nine brains:", ["9 brains"])).toBe(true);
    expect(shown("twenty-three years,", ["23 years"])).toBe(true);
    expect(shown("a hundred lines", ["100 lines of code"])).toBe(true);
    // Something else is said: they stay.
    expect(shown("the tank pulls away", ["it pulls away"])).toBe(false);
    expect(shown("and in the", ["it pulls away"])).toBe(false);
    expect(shown("21 people", ["35 people"])).toBe(false);
    expect(shown("it pulls away.", [])).toBe(false);
  });
});

test("a cue lands just before its word, and at once when the word was just said", () => {
  const words = say("the tank burst and the tank fell");
  expect(cueTime(words, "burst", 0, 2100)).toBeCloseTo(0.56);
  expect(cueTime(words, "tank #2", 0, 2100)).toBeCloseTo(1.46);
  expect(cueTime(words, "burst", 1200, 2100)).toBe(0);
  expect(cueTime(words, "syrup", 0, 2100)).toBeNull();
});

test("a number climbs written like the final one", () => {
  expect(countTo("28,500", 0.5)).toBe("14,250");
  expect(countTo("2.4", 0.5)).toBe("1.2");
  expect(countTo("$40", 0.25)).toBe("$10");
  expect(countTo("28,500", 1)).toBe("28,500");
  expect(countTo("half", 0.5)).toBe("half");
});

const visual = (over: Partial<Visual>): Visual => ({
  kind: "image",
  assetId: "6f1c1b7e-0000-4000-8000-0000000000b1",
  shows: "A tank",
  source: "https://commons.wikimedia.org/wiki/File:Tank.jpg",
  licence: "CC BY 2.0",
  credit: "Jane Doe",
  width: 1600,
  height: 2400,
  ...over,
});

test("the source line names who made it, and the site when nobody is known", () => {
  expect(sourceLine([visual({})])).toBe("Photo: Jane Doe, CC BY 2.0");
  expect(
    sourceLine([
      visual({
        credit: "Sound Recordist: Jane Doe, Photographer: John Roe (Uploader",
      }),
    ]),
  ).toBe("Photo: Jane Doe, John Roe, CC BY 2.0");
  expect(
    sourceLine([
      visual({ credit: "Unknown author Unknown author" }),
      visual({ credit: "Jane Doe", licence: "CC0" }),
    ]),
  ).toBe("Photos: Wikimedia Commons, CC BY 2.0 · Jane Doe, CC0");
  expect(
    sourceLine([
      visual({ kind: "page", source: "https://www.example.org/a/b" }),
    ]),
  ).toBe("Source: example.org");
  expect(sourceLine([], "a survey, 2026")).toBe("Source: a survey, 2026");
  expect(sourceLine([])).toBeNull();
});

describe("how a shot gives way to the next", () => {
  const scenes = (n: number, scene = "photo@1") =>
    Array.from({ length: n }, (_, i) => ({ id: `s${i}`, scene }));
  test("never the same twice in a row, and one flash at most", () => {
    const chosen = transitions(scenes(40), false);
    expect(chosen[0]).toBe("cut");
    chosen.forEach((c, i) => expect(c).not.toBe(chosen[i - 1]));
    expect(chosen.filter((c) => c === "flash").length).toBeLessThanOrEqual(1);
    expect(new Set(chosen).size).toBeGreaterThan(3);
  });
  test("a sober video only cuts and dissolves; a silence always dissolves", () => {
    expect(new Set(transitions(scenes(20), true))).toEqual(
      new Set(["cut", "dissolve"]),
    );
    expect(
      transitions(
        [...scenes(2), ...scenes(1, "silence@1"), ...scenes(1)],
        false,
      ).slice(2),
    ).toEqual(["dissolve", "dissolve"]);
  });
});

describe("a video with a look", () => {
  let container: HTMLDivElement | undefined;
  afterEach(() => container?.remove());
  const PHOTO = visual({});
  const video = (over: Partial<Storyboard> = {}): Storyboard => ({
    schemaVersion: 1,
    channelId: "6f1c1b7e-0000-4000-8000-0000000000c1",
    language: "en",
    width: 1080,
    height: 1920,
    fps: 30,
    look: "print",
    audio: {
      assetId: "6f1c1b7e-0000-4000-8000-0000000000a1",
      durationMs: 3000,
    },
    captions: { style: "pop", words: say("Then the tank burst and fell over") },
    scenes: [
      {
        id: "s1",
        scene: "photo@1",
        startMs: 0,
        endMs: 3000,
        side: "dark",
        props: {
          visual: PHOTO.assetId,
          cutout: false,
          focus: null,
          title: { text: "burst", on: "burst" },
          label: null,
          stamp: { text: "gone", on: "burst" },
        },
      },
    ],
    ...over,
  });
  async function show(storyboard: Storyboard, frame: number) {
    container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <Thumbnail
          component={StoryboardVideo}
          compositionWidth={1080}
          compositionHeight={1920}
          durationInFrames={90}
          fps={30}
          frameToDisplay={frame}
          inputProps={{
            storyboard,
            brandKit: DEFAULT_BRAND_KIT,
            audioSrc: null,
            zone: { top: 260, bottom: 420, left: 90, right: 150 },
            visuals: [{ ...PHOTO, url: "https://files.test/tank.jpg" }],
          }}
        />,
      );
    });
    return container;
  }

  test("shows the real picture with its source from the first frame", async () => {
    const el = await show(video(), 0);
    expect(
      el.querySelector('img[src="https://files.test/tank.jpg"]'),
    ).not.toBeNull();
    expect(el.querySelector("[data-source]")?.textContent).toBe(
      "Photo: Jane Doe, CC BY 2.0",
    );
    expect(
      el.querySelector('[data-caption-style="look"]')?.textContent,
    ).toContain("Then");
  });
  test("what is in the scene lands on its word", async () => {
    // "burst" is said at 900 ms.
    expect((await show(video(), 24)).textContent).not.toContain("gone");
    expect((await show(video(), 32)).textContent).toContain("gone");
  });
  test("photo cards never open on an empty table", async () => {
    const cards = video({
      scenes: [
        {
          id: "s1",
          scene: "photo-cards@1",
          startMs: 0,
          endMs: 3000,
          side: "light",
          props: {
            cards: [
              { visual: PHOTO.assetId, caption: "The tank", on: "burst" },
              { visual: PHOTO.assetId, caption: "The street", on: "fell" },
            ],
            title: null,
            label: null,
            stamp: null,
          },
        },
      ],
    });
    const el = await show(cards, 6);
    expect(el.textContent).toContain("The tank");
    expect(el.textContent).not.toContain("The street");
  });
  test("a sober video never shows a stamp", async () => {
    expect((await show(video({ sober: true }), 60)).textContent).not.toContain(
      "gone",
    );
  });
});
