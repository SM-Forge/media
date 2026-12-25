// @vitest-environment jsdom
import type { CaptionWord, Drawing } from "@media/schema";
import { Thumbnail } from "@remotion/player";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test } from "vitest";
import { DRAWING_LIGHT } from "../src/drawing-grounds.js";
import { cameraAt, timed, valueAt } from "../src/drawing-player.js";
import {
  catalogueForAgent,
  DEFAULT_BRAND_KIT,
  drawingRests,
  EXAMPLE_DRAWING,
  SCENES,
  sceneByRef,
  StoryboardVideo,
} from "../src/index.js";

// V12-27 (ADR-M14): a drawing is data, and the library plays it.

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

/** Words of 500 ms each. */
const say = (text: string): CaptionWord[] =>
  text.split(" ").map((w, i) => ({
    text: w,
    startMs: i * 500,
    endMs: i * 500 + 450,
    highlight: false,
  }));

const now = { on: null, delayMs: 0, forMs: 200 };
const move = {
  id: "a",
  prop: "x" as const,
  from: 0,
  to: 100,
  ease: "linear" as const,
  ...now,
};
const drawing = (over: Partial<Drawing> = {}): Drawing => ({
  idea: "A square.",
  ground: "look",
  light: "#ffeeaa",
  svg: '<svg viewBox="0 0 1080 1920"><g id="a"><rect width="90" height="90" fill="#123456"/></g><path id="line" d="M0 0L9 9" stroke="#ffffff"/></svg>',
  moves: [],
  loops: [],
  finish: [],
  particles: [],
  words: [],
  camera: [],
  ...over,
});

const shown: HTMLElement[] = [];
afterEach(() => shown.splice(0).forEach((c) => c.remove()));

async function show(
  d: Drawing | null,
  frame: number,
  {
    words = [],
    sober = false,
  }: { words?: CaptionWord[]; sober?: boolean } = {},
): Promise<HTMLElement> {
  const container = document.createElement("div");
  shown.push(container);
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <Thumbnail
        component={StoryboardVideo}
        inputProps={{
          storyboard: {
            schemaVersion: 1,
            channelId: "6f1c1b7e-0000-4000-8000-0000000000c1",
            language: "en",
            width: 1080,
            height: 1920,
            fps: 30,
            look: "night",
            ...(sober && { sober }),
            audio: { assetId: "none", durationMs: 5000 },
            captions: { style: "pop", words },
            scenes: [
              {
                id: "a",
                scene: "drawing@1",
                startMs: 0,
                endMs: 5000,
                side: "dark",
                props: {
                  brief: "A square that moves to the side",
                  instead: null,
                  drawing: d,
                },
              },
            ],
          },
          brandKit: DEFAULT_BRAND_KIT,
          audioSrc: null,
          zone: { top: 0, right: 0, bottom: 0, left: 0 },
        }}
        frameToDisplay={frame}
        durationInFrames={150}
        compositionWidth={1080}
        compositionHeight={1920}
        fps={30}
      />,
    );
  });
  return container.querySelector<HTMLElement>("[data-drawing]") ?? container;
}
/** The style of the group that holds what moves. */
const styleOf = (el: HTMLElement, id = "a") =>
  el.querySelector(`[id$="-${id}"]`)!.parentElement!.getAttribute("style")!;

describe("the player", () => {
  test("a move starts on its word, and stands at `from` before it", async () => {
    const d = drawing({ moves: [{ ...move, from: 20, on: "third" }] });
    const words = say("first second third fourth");
    expect(styleOf(await show(d, 20, { words }))).toContain("translate(20px");
    expect(styleOf(await show(d, 45, { words }))).toContain("translate(100px");
  });

  test("finish, loops and an outline that draws itself", async () => {
    const d = drawing({
      moves: [
        { ...move, id: "line", prop: "draw", from: 0, to: 1, forMs: 1000 },
      ],
      loops: [{ id: "a", prop: "rotate", amount: 5, everyMs: 900 }],
      finish: [
        { id: "a", kind: "glow", amount: 20 },
        { id: "a", kind: "soft", amount: 900 },
      ],
    });
    const el = await show(d, 15);
    expect(styleOf(el)).toContain("blur(16px)"); // kept in bounds
    expect(styleOf(el)).not.toContain("rotate(0deg)");
    const dash = el.querySelector("path")!.getAttribute("stroke-dashoffset");
    expect(Number(dash)).toBeCloseTo(0.5);
  });

  test("every kind of particle, on every ground", async () => {
    const kinds = ["dust", "drips", "sparks", "bubbles", "smoke"] as const;
    for (const [i, ground] of Object.keys(DRAWING_LIGHT).entries()) {
      const d = drawing({
        ground: ground as Drawing["ground"],
        particles: [
          {
            kind: kinds[i % kinds.length]!,
            x: 100,
            y: 100,
            width: 400,
            height: 400,
            colour: "#ff0000",
            count: 500,
            ...now,
            forMs: 3000,
          },
        ],
      });
      const specks = (await show(d, 9)).querySelectorAll(
        '[fill="#ff0000"], [stroke="#ff0000"]',
      );
      expect(specks.length).toBeGreaterThan(20);
      expect(specks.length).toBeLessThanOrEqual(90);
    }
  });

  test("a sober video has no stamp and no shake", async () => {
    const d = drawing({
      words: [
        {
          text: "LEAK",
          y: 500,
          size: 200,
          style: "stamp",
          ...now,
          forMs: 4000,
        },
      ],
      camera: [{ x: 540, y: 960, zoom: 1, shake: 30, ...now }],
    });
    const plane = (el: HTMLElement) =>
      el.querySelector("svg > g")!.getAttribute("transform")!;
    const loud = await show(d, 3);
    expect(loud.closest("body")!.textContent).toContain("LEAK");
    expect(plane(loud)).not.toMatch(/^translate\(540 960\)/);
    loud.closest("body")!.replaceChildren();
    const sober = await show(d, 3, { sober: true });
    expect(sober.closest("body")!.textContent).not.toContain("LEAK");
    expect(plane(sober)).toMatch(/^translate\(540 960\)/);
  });

  test("without a drawing yet, the scene says what it will show", async () => {
    expect((await show(null, 10)).textContent).toContain("A square that moves");
  });
});

describe("the parts", () => {
  test("a value goes from move to move and stays in bounds", () => {
    const moves = timed(
      [
        { ...move, to: 9999, delayMs: 1000 },
        { ...move, from: 5, to: 50, delayMs: 3000, forMs: 1000 },
      ],
      [0, 0],
    );
    expect(valueAt([], 1)).toBeUndefined();
    expect(valueAt(moves, 0)).toBe(0);
    expect(valueAt(moves, 2)).toBe(2500);
    expect(valueAt(moves, 3.5)).toBe(27.5);
  });

  test("a long glide lands on its word, even when it starts before the scene", () => {
    const glide = { ...move, from: -600, to: 0, delayMs: -6000, forMs: 6000 };
    expect(valueAt(timed([glide], [7]), 4)).toBe(-300);
    expect(valueAt(timed([glide], [7]), 7)).toBe(0);
    expect(valueAt(timed([glide], [4]), 0)).toBeCloseTo(-400);
    expect(valueAt(timed([glide], [4]), 4)).toBe(0);
  });

  test("the camera opens on its first stop, travels to the next, and never stands still", () => {
    const stop = { x: 200, y: 300, zoom: 2, shake: 0, ...now };
    const stops = timed(
      [stop, { ...stop, x: 800, zoom: 9, delayMs: 2000, forMs: 1000 }],
      [0, 0],
    );
    expect(cameraAt(stops, 0).x).toBe(200);
    expect(cameraAt(stops, 2.5).x).toBeCloseTo(500);
    expect(cameraAt(stops, 4).zoom).toBeLessThan(2.6);
    expect(cameraAt(stops, 1).zoom).toBeGreaterThan(cameraAt(stops, 0).zoom);
  });

  test("rests are the moments in which nothing new starts", () => {
    const words = say("one two three four five six seven eight");
    const d = drawing({
      moves: [
        { ...move, on: "two" },
        { ...move, on: "seven" },
        { ...move, to: 0, on: "four" }, // goes nowhere: no change
      ],
    });
    expect(drawingRests(d, words, 4)).toEqual([{ from: 0.66, to: 2.96 }]);
    expect(drawingRests(drawing(), [], 4)).toEqual([{ from: 0, to: 4 }]);
  });
});

describe("the scene", () => {
  const scene = sceneByRef("drawing@1")!;

  test("a stored drawing holds nothing that is not allowed", () => {
    const props = scene.defaultProps as { drawing: Drawing };
    const parse = (svg: string) =>
      scene.propsSchema.safeParse({
        ...props,
        drawing: { ...EXAMPLE_DRAWING, svg },
      }).success;
    expect(parse(EXAMPLE_DRAWING.svg)).toBe(true);
    expect(parse("<svg><script>x</script></svg>")).toBe(false);
    expect(parse("<svg><g></svg>")).toBe(false);
  });

  test("an agent is asked for the brief, never for the drawing", () => {
    expect(catalogueForAgent().some((c) => c.scene === "drawing@1")).toBe(
      false,
    );
    const ready = { ...scene };
    delete ready.draft;
    const [entry] = catalogueForAgent([ready]);
    expect(
      Object.keys((entry!.props as { properties: object }).properties),
    ).toEqual(["brief", "instead"]);
    expect(SCENES).toContain(scene);
  });
});
