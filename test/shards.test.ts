import { expect, test } from "vitest";
import { split } from "../vitest.shards.js";

// CI runs the tests in parts: none may be left out, and none may run twice.
const files = Array.from({ length: 101 }, (_, i) => `file-${i}`);
const seconds = (f: string) => (f === "file-7" ? 300 : 2);

test.each([1, 2, 6, 200])("each file is in exactly one of %i parts", (n) => {
  const parts = split(files, n, seconds);
  expect(parts).toHaveLength(n);
  expect(parts.flat().sort()).toEqual([...files].sort());
});

test("a long file gets fewer others beside it", () => {
  const parts = split(files, 4, seconds);
  const long = parts.find((p) => p.includes("file-7"))!;
  expect(long.length).toBeLessThan(
    Math.min(...parts.filter((p) => p !== long).map((p) => p.length)),
  );
});
