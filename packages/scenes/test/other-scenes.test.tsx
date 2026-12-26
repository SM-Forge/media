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
import { AREA } from "../src/scenes/type.js";
import { spokenTimes } from "../src/time.js";
import type { SceneVisual } from "../src/visuals.js";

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
  "size-comparison@2",
  "size-comparison@3",
  "crowd@1",
  "crowd@2",
  "timeline@1",
  "journey@1",
  "journey@2",
  "map@1",
  "chain@1",
  "chain@2",
  "grid@1",
  "before-after@1",
  "versus@1",
  "versus@2",
  "steps@1",
  "steps@2",
  "labels@1",
  "labels@2",
  "labels@3",
  "conversation@1",
  "app-screen@1",
  "quote@1",
  "quote@2",
  "presenter@1",
  "presenter@2",
  "ending@1",
  "ending@2",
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
    visuals = [],
  }: {
    props?: Record<string, unknown>;
    words?: CaptionWord[];
    look?: LookName;
    side?: Side;
    sober?: boolean;
    visuals?: SceneVisual[];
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
          visuals,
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
  test("is offered to agents (V12-28), in its last version only", () => {
    const [key, version] = ref.split("@");
    const last = !sceneByRef(`${key}@${Number(version) + 1}`);
    expect(
      catalogueForAgent(undefined, { avatar: true }).some(
        (c) => c.scene === ref,
      ),
    ).toBe(last);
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

  test("the captions say a word until the scene writes it (V12-36)", async () => {
    // Said at 300 ms; the second state comes on "wrote", at 1500 ms.
    const words = say("In late 2023, something else wrote back to us");
    const props = {
      before: { name: "Before", text: "Data", visual: null },
      after: { name: "Late 2023", text: "Noise", visual: null },
      on: "wrote",
    };
    const captions = async (on: string | null) =>
      (
        await show("before-after@1", 14, { props: { ...props, on }, words })
      ).querySelector('[data-caption-style="look"]');
    expect((await captions("wrote"))?.textContent).toContain("2023");
    // There as the scene opens: it is not said twice.
    expect(await captions(null)).toBeNull();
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
    expect(scene.captionsOnOther!(props, 1, when, "dark")).toBe(true);
    expect(scene.captionsOnOther!(props, 2.6, when, "dark")).toBe(false);
  });
});

describe("real pictures inside the scenes that explain (V12-36)", () => {
  const visuals = [
    {
      kind: "image" as const,
      assetId: "photo",
      shows: "The tank",
      source: "https://example.com/a",
      licence: "CC BY 2.0",
      credit: "Jane Doe",
      width: 1200,
      height: 900,
      url: "https://files.test/tank.jpg",
    },
    {
      kind: "logo" as const,
      assetId: "logo",
      shows: "curl",
      source: "https://example.com/b",
      licence: "Free",
      credit: "curl",
      width: 1024,
      height: 1024,
      url: "https://files.test/curl.svg",
    },
  ];
  const step = (text: string, visual: string | null) => ({
    text,
    visual,
    on: null,
  });
  const link = (text: string, visual: string | null) => ({
    ...step(text, visual),
    icon: null,
  });
  test.each([
    ["chain@2", { links: [link("One", "photo"), link("Two", null)] }],
    [
      "journey@2",
      {
        from: { name: "A", icon: null, visual: "photo" },
        to: { name: "B", icon: null, visual: "logo" },
      },
    ],
    ["steps@2", { steps: [step("One", "photo"), step("Two", "logo")] }],
    [
      "steps@2",
      {
        style: "countdown",
        steps: [step("One", "logo"), step("Two", "photo")],
      },
    ],
    [
      "size-comparison@2",
      {
        items: [
          { name: "A", value: "1 m", amount: 1, visual: null, on: null },
          { name: "B", value: "9 m", amount: 9, visual: "photo", on: null },
        ],
      },
    ],
  ])("%s shows them, and says whose they are", async (ref, props) => {
    const el = await show(ref, 105, { props, visuals });
    expect(
      el.querySelector('img[src="https://files.test/tank.jpg"]'),
    ).not.toBeNull();
    expect(el.querySelector("[data-source]")?.textContent).toContain(
      "Jane Doe, CC BY 2.0",
    );
    expect(el.innerHTML).not.toMatch(/NaN|Infinity|undefined/);
  });

  test.each([
    ["big-number@3", 1200, /brightness\(0?\.86\)/],
    ["big-words@2", 400, /blur\(1\.5px\)/],
  ])(
    "%s keeps the picture behind its words recognisable",
    async (ref, width, filter) => {
      const el = await show(ref, 60, {
        props: { backdrop: "photo" },
        visuals: [{ ...visuals[0]!, width, height: width * 2 }],
      });
      expect(
        el.querySelector('img[src="https://files.test/tank.jpg"]'),
      ).not.toBeNull();
      expect(el.innerHTML).toMatch(filter);
      expect(el.innerHTML).not.toMatch(/saturate\(0?\.8\)/);
    },
  );

  test("a label leaves the words it is about free, at the foot of a page too", async () => {
    const page = { ...visuals[0]!, kind: "page" as const, height: 2400 };
    const top = async (y: number) => {
      const marks = [{ x: 0.1, y, width: 0.8, height: 0.02 }];
      const label = { text: "The study", on: null };
      const el = await show("page@2", 100, {
        props: { visual: "photo", marks, label },
        visuals: [page],
      });
      const tag = [...el.querySelectorAll<HTMLElement>("div")].findLast(
        (d) => d.textContent === "The study" && d.style.top,
      )!;
      return Number.parseFloat(tag.style.top);
    };
    expect(await top(0.4)).toBeGreaterThan(1200);
    expect(await top(0.95)).toBeLessThan(600);
  });

  test("a web page keeps its lines whole, and what is around the words steps back", async () => {
    const page = { ...visuals[0]!, kind: "page" as const, height: 2400 };
    const marks = [{ x: 0.3, y: 0.5, width: 0.2, height: 0.01 }];
    const props = { visual: "photo", marks };
    const width = (el: HTMLElement) =>
      Number.parseFloat(
        el.querySelector<HTMLElement>("img")!.parentElement!.style.width,
      );
    const now = await show("page@2", 100, { props, visuals: [page] });
    expect(now.querySelectorAll("[data-aside]")).toHaveLength(2);
    expect(width(now)).toBeLessThan(972 * 1.09);
    const before = await show("page@1", 100, { props, visuals: [page] });
    expect(before.querySelectorAll("[data-aside]")).toHaveLength(0);
    expect(width(before)).toBeGreaterThan(972 * 1.3);
  });
});

test("names on a picture are always on its dark side (V12-36)", () => {
  const { captionsOnOther, defaultProps } = sceneByRef("labels@2")!;
  const when = () => 0;
  expect(captionsOnOther!(defaultProps as never, 1, when, "light")).toBe(true);
  expect(captionsOnOther!(defaultProps as never, 1, when, "dark")).toBe(false);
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

describe("nothing is cut, covered or lost (V12-44)", () => {
  const px = (value: string) => Number.parseFloat(value);
  /** The innermost element that holds exactly this text. */
  const holds = (el: HTMLElement, text: string) =>
    [...el.querySelectorAll<HTMLElement>("div")].findLast(
      (d) => d.textContent === text,
    )!;
  /** The nearest one around it that is placed in the frame. */
  const placed = (el: HTMLElement) => {
    let e = el;
    while (e.style.position !== "absolute") e = e.parentElement!;
    return e;
  };
  const scaleIn = (transform: string) =>
    Number(/ scale\(([\d.]+)\)/.exec(transform)![1]);

  const FACT = "It is only there for a single day";
  const side = (name: string) => ({
    ...{ name, fact: FACT, icon: "heart", visual: null, on: null },
  });
  /** Where a side's words end, once it has lost: two lines of its fact at most. */
  const words = async (ref: string, which: "first" | "second") => {
    const lost = which === "first" ? "second" : "first";
    const el = await show(ref, 118, {
      props: {
        first: side("One side"),
        second: side("The other"),
        winner: { which, on: null },
      },
    });
    const name = holds(el, lost === "first" ? "One side" : "The other");
    const block = placed(name);
    const fact = px(holds(block, FACT).style.fontSize) * 1.08;
    const height = 150 + 18 + px(name.style.fontSize) * 1.02 + 18 + fact;
    const half = (height * scaleIn(block.style.transform)) / 2;
    const middle = px(block.style.top);
    return { top: middle - half, bottom: middle + half };
  };
  test("the side that loses stays between the credit and the captions", async () => {
    expect((await words("versus@1", "first")).bottom).toBeGreaterThan(1410);
    expect((await words("versus@2", "first")).bottom).toBeLessThan(AREA.bottom);
    expect((await words("versus@1", "second")).top).toBeLessThan(262);
    expect((await words("versus@2", "second")).top).toBeGreaterThan(AREA.top);
  });

  test.each(["38,100", "1,234,567", "$1,234,567"])(
    "the number %s starts small enough to end inside the margins",
    async (value) => {
      const size = async (ref: string, unit: string, value: string) => {
        const props = { value, unit, style: "count", line: null };
        const el = await show(ref, 100, { props });
        return [value, unit].map((x) => px(holds(el, x).style.fontSize));
      };
      // As wide as it is drawn while it counts: every figure as wide as a 0.
      const zeros = value.replaceAll(/\d/g, "0");
      const [before, now] = [
        await size("big-number@3", "kilometres an hour", zeros),
        await size("big-number@4", "kilometres an hour", value),
      ];
      // In four seconds the camera and the number itself add 13 %.
      const room = (1080 - 2 * AREA.side) / (1.084 * 1.043);
      expect(now[0]! / before[0]!).toBeCloseTo(room / 1000, 1);
      expect(now[1]! / before[1]!).toBeCloseTo(room / 960, 1);
      // A short one is as large as it was.
      expect((await size("big-number@4", "km", value))[1]).toBe(190);
    },
  );

  test("a counted number is measured in figures of one width, as it is drawn", async () => {
    const size = async (ref: string, value: string) => {
      const props = { value, style: "count", unit: null, line: null };
      const el = await show(ref, 100, { props });
      return px(holds(el, value).style.fontSize);
    };
    expect(await size("big-number@4", "111111")).toBe(
      await size("big-number@4", "888888"),
    );
    expect(await size("big-number@3", "111111")).toBeGreaterThan(400);
  });

  test("a word too long for its column is broken, never smaller than can be read", async () => {
    const items = [1, 2, 3, 9].map((amount) => ({
      ...{ name: `UK MICROELECTRONICS${amount}`, value: "9 m", amount },
      ...{ on: null, visual: null },
    }));
    const el = await show("size-comparison@3", 110, { props: { items } });
    const { style } = holds(el, "UK MICROELECTRONICS1");
    expect(px(style.fontSize)).toBeGreaterThanOrEqual(24);
    expect(style.overflowWrap).toBe("anywhere");
    expect(style.whiteSpace).toBe("normal");
  });

  test("the marks of a crowd end above the captions", async () => {
    const props = { marks: 1000, lit: null };
    const mask = async (ref: string, frame: number) =>
      (await show(ref, frame, { props })).querySelector<SVGElement>(
        'svg[width="1080"][style*="overflow: visible"]',
      )!.style.maskImage;
    expect(await mask("crowd@1", 30)).toBe("");
    // While they come in, out of a soft edge; once all are there, the last row is whole.
    expect(await mask("crowd@2", 10)).toBe(
      `linear-gradient(black ${AREA.bottom - 90}px, transparent ${AREA.bottom + 12}px)`,
    );
    expect(await mask("crowd@2", 100)).toContain(`black ${AREA.bottom}px`);
  });

  test.each(["bars", "circles"])(
    "the names under %s keep to their own columns, at every moment",
    async (style) => {
      const items = [
        ["The smallest thing", 5],
        ["The middle one here", 40],
        ["The largest of all", 2785],
      ].map(([name, amount]) => ({
        ...{ name, value: `${amount} km`, amount, visual: null, on: null },
      }));
      for (const frame of [2, 24, 34, 60, 110]) {
        const el = await show("size-comparison@3", frame, {
          props: { items, style },
        });
        const boxes = items.map(({ name }) => {
          const line = holds(el, name as string);
          const middle = px(placed(line).style.left);
          const half = px(line.style.width) / 2;
          expect(px(line.style.fontSize)).toBeGreaterThanOrEqual(24);
          return { left: middle - half, right: middle + half };
        });
        expect(boxes[0]!.left).toBeGreaterThanOrEqual(AREA.side);
        expect(boxes[2]!.right).toBeLessThanOrEqual(1080 - AREA.side);
        expect(boxes[0]!.right).toBeLessThan(boxes[1]!.left);
        expect(boxes[1]!.right).toBeLessThan(boxes[2]!.left);
      }
    },
  );

  test("a label on something nobody would see is told, with what would do", () => {
    const { unclear } = resolveScene("labels@3")!;
    const picture = {
      ...{ kind: "image" as const, assetId: "park", shows: "A park" },
      ...{ source: "https://example.com/a", licence: "CC0", credit: null },
      ...{ width: 1440, height: 2560 },
    };
    const label = (text: string, size: number) => ({
      ...{ text, x: 0.5, y: 0.5, on: null, size },
    });
    const said = (visual: string, ...labels: object[]) =>
      unclear!({ visual, labels }, [picture]);
    expect(said("park", label("The tower", 0.6))).toBeUndefined();
    expect(
      said("park", label("The tower", 0.6), label("A walker", 0.02)),
    ).toMatch(/^"A walker" would point at .*at least 0\.1 of this picture/);
    // Without its picture nothing can be said.
    expect(said("other", label("A walker", 0.02))).toBeUndefined();
    // A wide picture is enlarged, so a smaller part of it can be seen.
    const wide = [{ ...picture, width: 3840, height: 1920 }];
    const small = { visual: "park", labels: [label("A boat", 0.06)] };
    expect(unclear!(small, wide)).toBeUndefined();
    expect(unclear!(small, [picture])).toBeDefined();
  });
});
