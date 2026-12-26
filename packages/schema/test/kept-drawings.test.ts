import { expect, test } from "vitest";
import { ClaimRequest, heardIn } from "../src/index.js";

// V12-52: which drawing a comment was left on, and what a worker says it takes.

test("a comment is on the scene whose words were heard, whatever their case and marks", () => {
  const spoken = ["The", "key", "turns,", "slowly."];
  expect(heardIn(["and", "Key", "turns"], spoken)).toBe(true);
  expect(heardIn(["turns", "key"], spoken)).toBe(false);
  expect(heardIn(["key"], spoken)).toBe(false);
  expect(heardIn([], spoken)).toBe(false);
});

test("a worker says it keeps drawings; anything else does not cost the claim", () => {
  const says = (keepsDrawings: unknown) =>
    ClaimRequest.parse({ worker: { runtime: "linux-cpu", keepsDrawings } })
      .worker;
  expect(says(true)).toEqual({ runtime: "linux-cpu", keepsDrawings: true });
  expect(says("later")).toMatchObject({ runtime: "linux-cpu" });
});
