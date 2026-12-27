import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";
import {
  applyDrawingChanges,
  checkDrawing,
  DrawingChanges,
  namedDrawing,
  numbersIn,
  UnusableChanges,
  type Drawing,
} from "../src/index.js";

// V12-67 (FR-SB-6): a drawing is corrected by a list of changes by id.

const { text, answers } = JSON.parse(
  await readFile(
    new URL(
      "../../../apps/worker/test/fixtures/drawing/clock.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as { text: string; answers: Drawing[] };
const rules = {
  text,
  figures: new Set(numbersIn(text)),
  side: "dark" as const,
};
/** A saved drawing, as checked: what changes are applied to. */
const saved = checkDrawing(answers[1]!, rules).drawing;

const none = {
  done: false,
  idea: null,
  ground: null,
  light: null,
  svg: null,
  moves: null,
  loops: null,
  finish: null,
  particles: null,
  words: null,
  camera: null,
};
const changes = (over: Partial<DrawingChanges> = {}) =>
  DrawingChanges.parse({ ...none, ...over });
const svgChange = (over: Partial<NonNullable<DrawingChanges["svg"]>>) =>
  changes({ svg: { replace: [], add: [], remove: [], ...over } });

const small: Drawing = {
  ...saved,
  svg: '<svg viewBox="0 0 9 9"><g id="a"><rect width="1" height="1"/><circle r="1"/></g><path d="M0 0L1 1"/><text font-size="40">a &#38; b</text></svg>',
  moves: saved.moves.slice(0, 3).map((m) => ({ ...m, id: "a" })),
  loops: [],
  finish: [],
  camera: [],
};
const move = { ...small.moves[0]!, to: 7 };

describe("changes to a drawing", () => {
  test("done, or nothing named: the drawing is the same", () => {
    for (const answer of [changes({ done: true }), changes(), svgChange({})])
      expect(applyDrawingChanges(saved, answer)).toEqual({
        drawing: saved,
        refused: [],
      });
  });

  test("every element can be named, and none keeps a name it did not need", () => {
    const named = namedDrawing(small) as {
      svg: string;
      moves: { key: string }[];
    };
    expect(named.svg).toContain('<rect width="1" height="1" id="n1"/>');
    expect(named.svg).toContain('<circle r="1" id="n2"/>');
    expect(named.moves.map((m) => m.key)).toEqual(["m1", "m2", "m3"]);
  });

  test("replace, add and remove; what is not named stays, in order", () => {
    const { drawing } = applyDrawingChanges(
      small,
      changes({
        idea: "Better.",
        svg: {
          replace: [{ id: "n2", svg: '<circle r="2"/>' }],
          add: [
            { before: "n1", after: null, svg: '<line x1="0"/>' },
            { before: null, after: "n4", svg: '<ellipse rx="1"/>' },
          ],
          remove: ["n3"],
        },
        moves: {
          replace: [{ key: "m2", value: move }],
          add: [
            { before: "m1", after: null, value: move },
            { before: null, after: null, value: move },
          ],
          remove: ["m3"],
        },
      }),
    );
    expect(drawing.svg).toBe(
      '<svg viewBox="0 0 9 9"><g id="a"><line x1="0"/><rect width="1" height="1"/><circle r="2"/></g><text font-size="40">a &#38; b</text><ellipse rx="1"/></svg>',
    );
    expect(drawing.moves).toEqual([move, small.moves[0], move, move]);
    expect(drawing).toEqual({
      ...small,
      idea: "Better.",
      svg: drawing.svg,
      moves: drawing.moves,
    });
  });

  test("a new move keeps the name it gives an element", () => {
    const { drawing } = applyDrawingChanges(
      small,
      changes({
        moves: {
          replace: [],
          add: [{ before: null, after: "m3", value: { ...move, id: "n1" } }],
          remove: [],
        },
      }),
    );
    expect(drawing.svg).toContain('id="n1"');
    expect(drawing.svg).not.toContain('id="n2"');
  });

  test("on a saved drawing: one element changed, all else as it was", () => {
    const named = namedDrawing(saved) as { svg: string };
    // The first circle that has no id of its own.
    const [, circle, id] = /(<circle [^>]*?) id="(n\d+)"\/>/.exec(named.svg)!;
    const { drawing } = applyDrawingChanges(
      saved,
      svgChange({ remove: [id!] }),
    );
    // An element that is left empty is written the short way.
    const without = saved.svg
      .replace(`${circle}/>`, "")
      .replace(/<(\w+)([^<>]*)><\/\1>/g, "<$1$2/>");
    expect(drawing.svg).toBe(without);
    expect(drawing.svg.length).toBeLessThan(saved.svg.length);
    expect({ ...drawing, svg: saved.svg }).toEqual(saved);
    expect(checkDrawing(drawing, rules).problems).toEqual([]);
  });

  test("what a new element may not have is left out and named", () => {
    const { drawing, refused } = applyDrawingChanges(
      small,
      svgChange({ replace: [{ id: "n1", svg: '<image/><rect r="2"/>' }] }),
    );
    expect(refused).toEqual(["<image>"]);
    expect(drawing.svg).not.toContain("image");
  });

  const rect = "<rect/>";
  test.each<[string, DrawingChanges, string]>([
    ["an unknown element", svgChange({ remove: ["n99"] }), "no element n99"],
    [
      "an unknown place",
      svgChange({ add: [{ before: null, after: "zz", svg: rect }] }),
      "no element zz",
    ],
    [
      "no place",
      svgChange({ add: [{ before: null, after: null, svg: rect }] }),
      "no place",
    ],
    [
      "two places",
      svgChange({ add: [{ before: "n1", after: "n2", svg: rect }] }),
      "both",
    ],
    [
      "twice the same",
      svgChange({ replace: [{ id: "n1", svg: rect }], remove: ["n1"] }),
      "twice",
    ],
    [
      "something inside what goes",
      svgChange({ remove: ["a", "n1"] }),
      "inside a",
    ],
    [
      "an element that cannot be read",
      svgChange({ replace: [{ id: "n1", svg: "<g>" }] }),
      "a change: the svg",
    ],
    [
      "no element",
      svgChange({ replace: [{ id: "n1", svg: " " }] }),
      "no element",
    ],
    [
      "an id that is taken",
      svgChange({ add: [{ before: "n1", after: null, svg: '<g id="a"/>' }] }),
      "used twice",
    ],
    [
      "an unknown move",
      changes({ moves: { replace: [], add: [], remove: ["m9"] } }),
      "no entry of moves m9",
    ],
    [
      "too many",
      changes({
        words: {
          replace: [],
          add: Array.from({ length: 4 }, () => ({
            before: null,
            after: null,
            value: {
              text: "no",
              y: 1,
              size: 40,
              style: "slam" as const,
              on: null,
              delayMs: 0,
              forMs: 1,
            },
          })),
          remove: [],
        },
      }),
      "not valid",
    ],
    ["done with changes", changes({ done: true, idea: "x" }), "says done"],
  ])("%s is refused", (_, answer, why) => {
    const run = () => applyDrawingChanges(small, answer);
    expect(run).toThrow(UnusableChanges);
    expect(run).toThrow(why);
  });
});
