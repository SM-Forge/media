// @vitest-environment jsdom
import {
  LOOK_NAMES,
  type CaptionWord,
  type Storyboard,
  type Visual,
  safeZoneFor,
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
import { distance, fromOklch, toOklch } from "../src/colour.js";
import { tonePalette } from "../src/looks.js";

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

/** Every hue, from very dull to very vivid and from very dark to very pale. */
const EVERY_ACCENT = Array.from({ length: 24 }, (_, h) =>
  [0.04, 0.12, 0.3].flatMap((c) =>
    [0.12, 0.3, 0.5, 0.7, 0.85, 0.96].map((l) =>
      fromOklch([l, c, ((h * 15 - 180) * Math.PI) / 180]),
    ),
  ),
).flat();
const GREYS = [
  "#000000",
  "#101010",
  "#5a5a5a",
  "#808080",
  "#fafafa",
  "#ffffff",
];
const SIDES = LOOK_NAMES.flatMap((look) =>
  (["dark", "light"] as const).map((side) => [look, side] as const),
);
/** Degrees between two hues, 0 to 180. */
const turn = (a: string, b: string) => {
  const d = Math.abs(toOklch(a)[2] - toOklch(b)[2]) * (180 / Math.PI);
  return Math.min(d, 360 - d);
};

describe("the channel's accent in every look (V12-91)", () => {
  test.each(SIDES)(
    "%s, %s: the hue is the channel's and the contrast is enough",
    (look, side) => {
      for (const accent of [...EVERY_ACCENT, ...GREYS]) {
        const tone = toneFor(look, side, { accent });
        if (tone.ground === accent) {
          // Bold: the accent is the ground, and black or white stands on it.
          expect(contrast(tone.ink, accent), accent).toBeGreaterThan(4.2);
          expect(tone.accent).toBe(tone.ink);
          continue;
        }
        expect(
          contrast(tone.accent, tone.ground),
          accent,
        ).toBeGreaterThanOrEqual(side === "dark" ? 5 : 3);
        expect(contrast(tone.onAccent, tone.accent), accent).toBeGreaterThan(3);
        const [, was] = toOklch(accent);
        const [, chroma] = toOklch(tone.accent);
        expect(chroma, accent).toBeLessThan(was + 0.01);
        // Eight bits a colour: the hue of a near-grey is only a rounding.
        if (chroma > 0.03)
          expect(turn(tone.accent, accent), accent).toBeLessThan(5);
      }
    },
  );

  test("an accent that can be read stays as it is, another moves no further than it must", () => {
    expect(toneFor("night", "dark", { accent: "#4fd1c5" }).accent).toBe(
      "#4fd1c5",
    );
    const { accent, onAccent, ground } = toneFor("night", "light", {
      accent: "#4fd1c5",
    });
    expect(contrast(accent, ground)).toBeLessThan(3.1);
    expect(onAccent).toBe("#ffffff");
    // A deep teal, not a grey.
    expect(toOklch(accent)[1]).toBeGreaterThan(0.09);
  });

  test("a grey stays grey", () => {
    for (const accent of GREYS)
      for (const [look, side] of SIDES)
        if (look !== "bold")
          expect(
            toOklch(toneFor(look, side, { accent }).accent)[1],
          ).toBeLessThan(0.005);
  });

  test("an alert is seen on a ground of nearly its own colour", () => {
    const red = toneFor("bold", "dark", { accent: "#e5484d" });
    expect(red.ground).toBe("#e5484d");
    expect(distance(red.alert, red.ground)).toBeGreaterThan(0.2);
    expect(contrast(red.onAlert, red.alert)).toBeGreaterThan(4.5);
    // Elsewhere the look keeps its own.
    expect(toneFor("bold", "dark", { accent: "#1e3a8a" }).alert).toBe(
      "#ff3d57",
    );
  });

  test("words in the accent can be read on its soft tint, in the scenes from before", () => {
    for (const [look, side] of SIDES)
      for (const accent of EVERY_ACCENT) {
        const { accent: ink, accentSoft } = tonePalette(
          toneFor(look, side, { accent }),
        );
        const [, a, share, b] = /(#\w{6}) (\d+)%, (#\w{6})/.exec(accentSoft)!;
        const part = Number(share) / 100;
        const mixed = [1, 3, 5].map((i) =>
          Math.round(
            parseInt(a!.slice(i, i + 2), 16) * part +
              parseInt(b!.slice(i, i + 2), 16) * (1 - part),
          )
            .toString(16)
            .padStart(2, "0"),
        );
        expect(
          contrast(ink, `#${mixed.join("")}`),
          `${look} ${side} ${accent}`,
        ).toBeGreaterThan(2.7);
      }
  });
});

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
            zone: safeZoneFor([]),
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
  test("only a caption too wide for the platforms' buttons shrinks (V12-96)", async () => {
    const said = async (text: string) => {
      const el = await show(
        video({ captions: { style: "pop", words: say(text) } }),
        1,
      );
      const box = el.querySelector<HTMLElement>('[data-caption-style="look"]')!;
      return [box.style.fontSize, box.style.left, box.style.right];
    };
    expect(await said("Then the tank")).toEqual(["76px", "120px", "120px"]);
    expect(await said("Everything changes today.")).toEqual([
      "51px",
      "120px",
      "120px",
    ]);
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
