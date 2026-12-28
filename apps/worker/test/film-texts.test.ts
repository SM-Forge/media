import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec } from "@media/agents";
import type { ShownText, TextSample } from "@media/scenes";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  contrastOf,
  layoutFindings,
  textFindings,
} from "../src/checks/texts.js";

// V12-47 (FR-RD-4): every text on screen can be read.

const shown = (text: string, over: Partial<ShownText> = {}): ShownText => ({
  text,
  x: 100,
  y: 600,
  width: 400,
  height: 80,
  size: 60,
  whole: 1,
  opacity: 1,
  ink: [250, 250, 250],
  role: "scene",
  ...over,
});
const caption = (text: string, over: Partial<ShownText> = {}) =>
  shown(text, { role: "caption", y: 1400, height: 90, ...over });

/** What is on screen from one second to another, sampled six times a second. */
function film(
  ...parts: [fromSec: number, toSec: number, ...texts: ShownText[]][]
): TextSample[] {
  const end = Math.max(...parts.map(([, to]) => to));
  return Array.from({ length: end * 6 }, (_, i) => ({
    frame: i * 5,
    texts: parts.flatMap(([from, to, ...texts]) =>
      i / 6 >= from && i / 6 < to ? texts : [],
    ),
  }));
}

describe("what the layout says", () => {
  test("a text that is large, whole, and there for long enough is fine", () => {
    expect(
      layoutFindings(
        film(
          [0, 2, shown("Half a mile")],
          [0, 4, caption("they walked")],
          // Barely there while it comes in and goes out.
          [2, 2.3, shown("Next", { opacity: 0.3 })],
          [2.3, 4, shown("Next")],
          // A credit only has to be there.
          [
            0,
            0.4,
            shown("Photo: NASA, Public domain", { role: "fine", size: 21 }),
          ],
        ),
      ),
    ).toEqual([]);
    expect(layoutFindings([])).toEqual([]);
  });

  test("too small", () => {
    expect(
      layoutFindings(film([1, 3, shown("assigned", { size: 20 })])),
    ).toEqual([
      {
        check: "text",
        atMs: 1_000,
        what: "“assigned” is too small to read on a phone.",
      },
    ]);
  });

  test("gone too fast", () => {
    const six = "One two three four five six";
    expect(layoutFindings(film([1, 1.5, shown(six)], [2, 3]))).toEqual([
      { check: "text", atMs: 1_000, what: `“${six}” is gone after 0.5 s.` },
    ]);
    // Four words can be read in that time.
    expect(
      layoutFindings(film([1, 1.5, shown("Two hundred years later")], [2, 3])),
    ).toEqual([]);
    // Shown again later: each time counts.
    expect(
      layoutFindings(film([0, 3, shown(six)], [5, 5.5, shown(six)], [6, 7])),
    ).toHaveLength(1);
  });

  test("text that is being written, and a number that counts, are on their way", () => {
    expect(
      layoutFindings(
        film(
          [0, 0.34, shown("git reset one two three four")],
          [0.34, 2, shown("git reset one two three four five")],
          [0, 0.34, shown("1,204", { y: 900 })],
          [0.34, 2, shown("1,602", { y: 900 })],
        ),
      ),
    ).toEqual([]);
  });

  test("cut off", () => {
    const long =
      "A sentence that is far too long for the place it was given on the screen";
    expect(layoutFindings(film([0, 2, shown(long, { whole: 0.6 })]))).toEqual([
      {
        check: "text",
        atMs: 0,
        what: "“A sentence that is far too long for the place it was given…” is cut off.",
        redo: "storyboard",
      },
    ]);
  });

  test("under the captions, also when it is a huge letter", () => {
    const letter = shown("P", { y: 1200, width: 300, height: 400, size: 250 });
    const word = caption("partition", { x: 80, width: 200 });
    expect(layoutFindings(film([0, 3, letter], [1, 3, word]))).toEqual([
      {
        check: "text",
        atMs: 1_000,
        what: "“P” is under the captions for 2.0 s.",
        redo: "storyboard",
      },
    ]);
    // For a moment, or side by side, is fine.
    expect(layoutFindings(film([0, 3, letter], [1, 1.1, word]))).toEqual([]);
    expect(
      layoutFindings(
        film([0, 3, letter], [1, 3, caption("partition", { x: 500 })]),
      ),
    ).toEqual([]);
  });

  test("a label that slides behind the captions on its way out (V12-78)", () => {
    const word = caption("over and over", { x: 80, width: 500 });
    const label = (y: number) => shown("squeezed", { y, width: 260 });
    expect(
      layoutFindings(
        film(
          [0, 3, word],
          [0, 2, label(1_200)],
          [2, 2.1, label(1_325)],
          [2.1, 2.3, label(1_360)],
          [2.3, 2.5, label(1_390)],
        ),
      ),
    ).toEqual([
      {
        check: "text",
        atMs: 2_167,
        what: "“squeezed” is under the captions for 0.3 s.",
        redo: "storyboard",
      },
    ]);
  });
});

const [W, H] = [540, 960];
/** A frame of one colour, with a text drawn as stripes of its own. */
function frame(
  behind: number[],
  texts: { at: ShownText; ink: number[] }[] = [],
): Uint8Array {
  const rgb = new Uint8Array(W * H * 3);
  for (let i = 0; i < W * H; i += 1) rgb.set(behind, i * 3);
  for (const { at, ink } of texts)
    for (let y = at.y / 2; y < (at.y + at.height) / 2; y += 1)
      for (let x = at.x / 2; x < (at.x + at.width) / 2; x += 1)
        if (x % 4 === 0) rgb.set(ink, (Math.floor(y) * W + Math.floor(x)) * 3);
  return rgb;
}
const WHITE = [250, 250, 250];

describe("what is behind a text", () => {
  const text = shown("Half a mile");

  test("the contrast, as WCAG counts it", () => {
    expect(
      contrastOf(text, frame([0, 0, 0], [{ at: text, ink: WHITE }])),
    ).toBeCloseTo(20.2, 0);
    expect(
      contrastOf(text, frame([170, 170, 170], [{ at: text, ink: WHITE }])),
    ).toBeLessThan(2.5);
  });

  test("a colour as good as its own", () => {
    expect(contrastOf(text, frame([245, 245, 245]))).toBe(1);
    // Neither its colour nor far from it.
    expect(
      contrastOf(text, frame([195, 195, 195], [{ at: text, ink: WHITE }])),
    ).toBe(1);
  });

  test("a text behind something, outside the film or in no plain colour says nothing", () => {
    expect(contrastOf(text, frame([0, 0, 0]))).toBeUndefined();
    expect(
      contrastOf(shown("Gone", { x: 2_000 }), frame([0, 0, 0])),
    ).toBeUndefined();
    expect(
      contrastOf(shown("Shade", { ink: null }), frame(WHITE)),
    ).toBeUndefined();
  });
});

describe("the film", () => {
  let cwd: string;
  beforeAll(async () => {
    cwd = await mkdtemp(join(tmpdir(), "film-texts-"));
  });
  afterAll(() => rm(cwd, { recursive: true, force: true }));
  const pale = shown("Pale", { y: 300 });
  const late = shown("Late", { y: 700 });
  /** The film as FFmpeg gives it: a frame every half second. */
  const exec: Exec = async ({ args, cwd: dir }) => {
    const grey = (texts: Parameters<typeof frame>[1]) =>
      frame([170, 170, 170], texts);
    const dark = frame([0, 0, 0], [{ at: late, ink: WHITE }]);
    await writeFile(
      join(dir, args.at(-1)!),
      Buffer.concat([
        grey([{ at: pale, ink: WHITE }]),
        grey([
          { at: pale, ink: WHITE },
          { at: late, ink: WHITE },
        ]),
        dark,
      ]),
    );
    return { code: 0, stdout: "", stderr: "", timedOut: false, durationMs: 1 };
  };

  test("a text that never stands out; one clear moment is enough", async () => {
    expect(
      await textFindings(
        exec,
        cwd,
        "final.mp4",
        film(
          [0, 0.9, pale],
          [0.4, 1.5, late],
          [0, 1.5, shown("Coming", { opacity: 0.7 })],
          // A key of a drawn keyboard.
          [0, 0.9, shown("T", { y: 300 })],
          [2, 3],
        ),
      ),
    ).toEqual([
      {
        check: "text",
        atMs: 0,
        what: "“Pale” is hard to tell from what is behind it.",
      },
    ]);
  });

  test("a render that said nothing cannot be checked", async () => {
    await expect(textFindings(exec, cwd, "final.mp4", [])).rejects.toThrow(
      "the render reported no texts",
    );
  });
});
