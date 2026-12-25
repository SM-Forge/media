// @vitest-environment jsdom
import {
  generateLook,
  type CaptionWord,
  type LookName,
  type Side,
  type Storyboard,
} from "@media/schema";
import { Thumbnail } from "@remotion/player";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test } from "vitest";
import { COUNTRIES } from "../src/countries.js";
import { GLYPH_NAMES, GLYPHS } from "../src/glyphs.js";
import {
  DEFAULT_BRAND_KIT,
  catalogueForAgent,
  sceneByRef,
  StoryboardVideo,
  resolveScene,
} from "../src/index.js";
import { spokenTimes } from "../src/time.js";

// V12-26: the scenes that show how much, where, in what order and who.

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const REFS = [
  "size-comparison@1",
  "crowd@1",
  "timeline@1",
  "journey@1",
  "map@1",
  "chain@1",
  "grid@1",
  "before-after@1",
  "versus@1",
  "steps@1",
  "labels@1",
  "conversation@1",
  "app-screen@1",
  "quote@1",
  "presenter@1",
  "ending@1",
] as const;

/** Words of 300 ms each, one after the other. */
const say = (text: string): CaptionWord[] =>
  text.split(" ").map((w, i) => ({
    text: w,
    startMs: i * 300,
    endMs: i * 300 + 290,
    highlight: false,
  }));

let container: HTMLDivElement | undefined;
afterEach(() => container?.remove());

async function show(
  ref: string,
  frame: number,
  {
    props = {},
    words = [],
    look = "night",
    side = "dark",
    sober = false,
  }: {
    props?: Record<string, unknown>;
    words?: CaptionWord[];
    look?: LookName;
    side?: Side;
    sober?: boolean;
  } = {},
): Promise<HTMLElement> {
  const storyboard: Storyboard = {
    schemaVersion: 1,
    channelId: "6f1c1b7e-0000-4000-8000-0000000000c1",
    language: "en",
    width: 1080,
    height: 1920,
    fps: 30,
    look,
    ...(sober && { sober }),
    audio: {
      assetId: "6f1c1b7e-0000-4000-8000-0000000000a1",
      durationMs: 4000,
    },
    captions: { style: "pop", words },
    scenes: [
      {
        id: "s1",
        scene: ref,
        startMs: 0,
        endMs: 4000,
        side,
        props: { ...(sceneByRef(ref)!.defaultProps as object), ...props },
      },
    ],
  };
  container?.remove();
  container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <Thumbnail
        component={StoryboardVideo}
        compositionWidth={1080}
        compositionHeight={1920}
        durationInFrames={120}
        fps={30}
        frameToDisplay={frame}
        inputProps={{
          storyboard,
          brandKit: DEFAULT_BRAND_KIT,
          audioSrc: null,
          zone: { top: 260, bottom: 420, left: 90, right: 150 },
          visuals: [],
          avatar: generateLook("test", { accent: "#ff7a1a", fg: "#16181d" }),
        }}
      />,
    );
  });
  return container;
}

describe.each(REFS)("%s", (ref) => {
  test.each([
    ["night", "dark"],
    ["paper", "light"],
    ["bold", "light"],
    ["print", "dark"],
  ] as const)("is drawn in %s, %s side, sober too", async (look, side) => {
    for (const sober of [false, true]) {
      const el = await show(ref, 105, { look, side, sober });
      expect(el.textContent).not.toBe("");
      expect(el.innerHTML).not.toMatch(/NaN|Infinity|undefined/);
    }
  });
  test("never opens empty, even when its words come late", async () => {
    const el = await show(ref, 8);
    const marks = el.querySelectorAll("svg path").length;
    expect((el.textContent ?? "").length + marks).toBeGreaterThan(1);
  });
  test("is offered to agents (V12-28)", () => {
    expect(
      catalogueForAgent(undefined, { avatar: true }).map((c) => c.scene),
    ).toContain(ref);
  });
});

describe("words and pictures land on what is said", () => {
  test("a link of the chain waits for its word", async () => {
    const words = say("It hit the walls and then the whole bridge fell");
    const props = {
      links: [
        { text: "Walls", icon: null, visual: null, on: null },
        { text: "Bridge", icon: null, visual: null, on: "bridge" },
      ],
    };
    // "bridge" is said at 2400 ms.
    expect(
      (await show("chain@1", 60, { props, words })).textContent,
    ).not.toContain("Bridge");
    expect((await show("chain@1", 85, { props, words })).textContent).toContain(
      "Bridge",
    );
  });

  test("a line is written as it is spoken; another phrase does not count", () => {
    const words = say("So would you have bet on it");
    const at = spokenTimes(["Would", "you", "bet"], words, 0, 4);
    expect(at[0]).toBeCloseTo(0.3, 0);
    expect(at[0]).toBeLessThan(at[1]!);
    expect(at[2]).toBeCloseTo(1.2, 0);
  });

  test("a line that is not spoken is written at a steady pace, before the end", () => {
    const at = spokenTimes(["One", "two", "three"], say("Nothing of it"), 0, 4);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(new Set(at).size).toBe(3);
    expect(at.at(-1)).toBeLessThan(3.1);
  });

  test("the captions follow the ground when a scene changes sides", () => {
    const scene = sceneByRef("before-after@1")!;
    const props = { ...(scene.defaultProps as object), on: "paint" } as never;
    const when = () => 2;
    expect(scene.captionsOnOther!(props, 1, when)).toBe(true);
    expect(scene.captionsOnOther!(props, 2.6, when)).toBe(false);
  });
});

describe("the choices have limits", () => {
  const parse = (ref: string, props: Record<string, unknown>) => {
    const s = sceneByRef(ref)!;
    return s.propsSchema.safeParse({
      ...(s.defaultProps as object),
      ...props,
    }).success;
  };
  test("a keyword to comment only goes with the keyword ending", () => {
    expect(parse("ending@1", { style: "question", keyword: null })).toBe(true);
    expect(parse("ending@1", { style: "question", keyword: "check" })).toBe(
      false,
    );
    expect(parse("ending@1", { style: "keyword", keyword: "check" })).toBe(
      true,
    );
    expect(parse("ending@1", { style: "keyword", keyword: null })).toBe(false);
  });
  test("only countries that are on the map", () => {
    const at = (country: string) =>
      parse("map@1", { places: [{ country, name: null, on: null }] });
    expect(at("SE")).toBe(true);
    expect(at("ZZ")).toBe(false);
    expect(at("toString")).toBe(false);
  });
});

test("the map has the countries the world counts, each with a place on land", () => {
  const all = Object.entries(COUNTRIES);
  expect(all.length).toBeGreaterThan(190);
  for (const code of ["US", "BR", "SE", "FR", "GB", "NO", "MA", "JP", "ZA"])
    expect(COUNTRIES[code], code).toBeDefined();
  for (const [code, c] of all) {
    expect(code).toMatch(/^[A-Z]{2}$/);
    // Too small for a shape: a dot marks its place.
    expect(c.d, code).toMatch(/^(M|$)/);
    // The name is written inside the country's own box.
    const [x, y, w, h] = c.box;
    expect(c.at[0] >= x - 1 && c.at[0] <= x + w + 1, code).toBe(true);
    expect(c.at[1] >= y - 1 && c.at[1] <= y + h + 1, code).toBe(true);
  }
});

test("every small shape is drawn", () => {
  for (const name of GLYPH_NAMES) expect(GLYPHS[name]).toMatch(/^[Mm]/);
});

test("a grid cannot change more parts than it has (V12-28)", () => {
  const { untrue } = resolveScene("grid@1")!;
  const change = (parts: number, how: string) => ({
    parts,
    how,
    title: null,
    on: null,
  });
  const of = (...changes: object[]) =>
    untrue!({ columns: 8, rows: 1, changes });
  expect(of(change(1, "light"), change(7, "fade"))).toBeUndefined();
  expect(of(change(8, "light"), change(7, "fade"))).toContain(
    "take 15 parts and it has 8",
  );
});
