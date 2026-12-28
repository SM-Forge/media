import { describe, expect, test } from "vitest";
import {
  filmFaults,
  isBroken,
  lettersIn,
  sourceDoubt,
  type FilmFinding,
} from "../src/index.js";

// V14-7 (FR-RD-4, FR-AP-3, ADR-M26): what a check decides.

const found = (redo?: FilmFinding["redo"]): FilmFinding => ({
  check: "text",
  atMs: 100,
  what: "“X” is cut off.",
  ...(redo && { redo }),
});
const checks = (...redo: FilmFinding["redo"][]) => ({
  checks: { ran: [], findings: redo.map(found) },
});

describe("the faults of a film", () => {
  test("a film nobody measured, a whole one and one with remarks have none", () => {
    for (const film of [{}, { broken: [] }, checks(undefined, undefined)]) {
      expect(filmFaults(film)).toBeNull();
      expect(isBroken(film)).toBe(false);
    }
    expect(isBroken(undefined)).toBe(false);
  });
  test("each step once, in the order of the pipeline; none that follows another of them", () => {
    const redo = (...r: FilmFinding["redo"][]) =>
      filmFaults(checks(...r))!.redo;
    expect(redo("voice", undefined, "voice")).toEqual(["voice"]);
    expect(redo("voice", "storyboard")).toEqual(["storyboard", "voice"]);
    expect(redo("final", "preview")).toEqual(["preview"]);
    expect(redo("preview", "storyboard")).toEqual(["storyboard"]);
  });
  test("a broken film is drawn again, whatever else was found", () => {
    expect(
      filmFaults({ ...checks("voice"), broken: [{ what: "black", atMs: 5 }] }),
    ).toEqual({
      redo: ["final"],
      found: [{ atMs: 5, what: "The picture is black.", redo: "final" }],
    });
  });
});

test("the owner decides on a contradiction, and on whatever is not clear or not said", () => {
  const says = (verdict: "agree" | "one_source" | "contradict" | "unclear") =>
    sourceDoubt({ sources: { point: "p", verdict, sides: [] } });
  expect(says("agree")).toBeNull();
  expect(says("one_source")).toBeNull();
  expect(says("contradict")).toBe("contradict");
  for (const doubt of [
    says("unclear"),
    sourceDoubt({ sources: null }),
    sourceDoubt({}),
    sourceDoubt(undefined),
  ])
    expect(doubt).toBe("unclear");
});

test("numbers in letters, from thirteen on, with their value", () => {
  const values = (text: string) => lettersIn(text).map((n) => n.value);
  expect(values("Fifty-seven thousand people in nineteen sixty-two.")).toEqual([
    57_000, 1962,
  ]);
  expect(values("two hundred and fifty, three million, twenty-one")).toEqual([
    250, 3_000_000, 21,
  ]);
  expect(lettersIn("It has two hundred and more.")).toEqual([
    { value: 200, words: "two hundred" },
  ]);
  // Not a figure: a few of them, a manner of speaking, a list.
  expect(values("one or two of a hundred ways, in a million years")).toEqual(
    [],
  );
  expect(values("Three, two, one. Twelve of them.")).toEqual([]);
});
