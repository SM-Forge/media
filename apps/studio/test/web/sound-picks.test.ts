import { expect, test } from "vitest";
import { pickAll, playingSounds } from "../../src/web/sound-picks.js";
import { placedSound } from "../helpers/sounds.js";

// PRD FR-SD-4: which recording each sound plays.

const none = new Set<string>();
const sounds = [
  placedSound("m1", ["cc0-a", "cc0-b", "cc0-c"]),
  placedSound("m2", ["cc0-d"], { chosen: null }),
];
const chosen = (...given: Parameters<typeof playingSounds>) =>
  playingSounds(...given).map((s) => s.chosen);

test("the owner's pick plays, else what the worker chose", () => {
  expect(chosen(sounds, {}, none)).toEqual([0, null]);
  expect(chosen(sounds, { m1: 2, m2: 0 }, none)).toEqual([2, 0]);
  expect(chosen(sounds, { m1: null }, none)).toEqual([null, null]);
});

test("a banned one gives way to the next, then to silence, and comes back", () => {
  expect(chosen(sounds, {}, new Set(["cc0-a"]))).toEqual([1, null]);
  expect(chosen(sounds, { m1: 1 }, new Set(["cc0-b"]))).toEqual([0, null]);
  expect(chosen(sounds, {}, new Set(["cc0-a", "cc0-b", "cc0-c"]))).toEqual([
    null,
    null,
  ]);
  // Silence stays silence, whatever is banned.
  expect(chosen(sounds, { m1: null }, new Set(["cc0-a"]))).toEqual([
    null,
    null,
  ]);
});

test("all at once: silent, then as they were", () => {
  const silent = pickAll({ m9: 1 }, sounds, false);
  expect(silent).toEqual({ m9: 1, m1: null, m2: null });
  expect(pickAll(silent, sounds, true)).toEqual({ m9: 1, m1: 0, m2: 0 });
});
