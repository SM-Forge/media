import { describe, expect, test } from "vitest";
import { lineDiff, MAX_DIFF_LINES, outputText } from "../src/domain/index.js";

const ops = (before: string, after: string) =>
  lineDiff(before, after).map((l) => `${l.op[0]} ${l.text}`);

describe("lineDiff (FR-PL-7)", () => {
  test("identical texts are all kept", () => {
    expect(ops("a\nb", "a\nb")).toEqual(["s a", "s b"]);
  });

  test("a changed line is removed, then added", () => {
    expect(ops("a\nb\nc", "a\nB\nc")).toEqual(["s a", "r b", "a B", "s c"]);
  });

  test("insertions and deletions at both ends", () => {
    expect(ops("b\nc", "a\nb\nc\nd")).toEqual(["a a", "s b", "s c", "a d"]);
    expect(ops("a\nb\nc\nd", "b\nc")).toEqual(["r a", "s b", "s c", "r d"]);
  });

  test("empty texts", () => {
    expect(ops("", "")).toEqual([]);
    expect(ops("", "a\nb")).toEqual(["a a", "a b"]);
    expect(ops("a", "")).toEqual(["r a"]);
  });

  test("keeps the longest common part", () => {
    expect(ops("x\na\nb\nc", "a\nb\nc\nx")).toEqual([
      "r x",
      "s a",
      "s b",
      "s c",
      "a x",
    ]);
  });

  test("past the size limit: everything removed, then everything added", () => {
    const big = Array.from({ length: MAX_DIFF_LINES + 1 }, (_, i) => `${i}`);
    const diff = lineDiff(big.join("\n"), "0");
    expect(diff).toHaveLength(MAX_DIFF_LINES + 2);
    expect(diff[0]).toEqual({ op: "remove", text: "0" });
    expect(diff.at(-1)).toEqual({ op: "add", text: "0" });
  });
});

describe("outputText", () => {
  test("indented JSON with sorted keys, or nothing for no output", () => {
    expect(outputText({ a: [1] })).toBe('{\n  "a": [\n    1\n  ]\n}');
    expect(outputText({ b: 1, a: { d: 2, c: [{ f: 3, e: 4 }] } })).toBe(
      outputText({ a: { c: [{ e: 4, f: 3 }], d: 2 }, b: 1 }),
    );
    expect(outputText(null)).toBe("");
    expect(outputText(undefined)).toBe("");
  });
});
