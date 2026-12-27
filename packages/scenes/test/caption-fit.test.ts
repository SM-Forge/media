import { safeZoneFor } from "@media/schema";
import { describe, expect, test } from "vitest";
import {
  CAPTION_MIN_PX,
  CAPTION_ROOM,
  fittingSize,
  textEm,
} from "../src/caption-fit.js";
import { captionFontSize, widestLine } from "../src/captions.js";

// V12-96 (FR-RD-3, TRD §8): only a caption too wide for the margins changes.

describe("how wide a caption is", () => {
  test("narrow and wide letters, accents and letters it does not know", () => {
    expect(textEm("ill")).toBeCloseTo(0.9);
    expect(textEm("WWW")).toBeCloseTo(3.24);
    expect(textEm("Écran")).toBe(textEm("Ecran"));
    expect(textEm("字")).toBe(1);
  });
  test("one that fits keeps its size; a wider one shrinks to the room, never under the minimum", () => {
    expect(fittingSize(76, 9, 690)).toBe(76);
    expect(fittingSize(76, 10, 690)).toBe(69);
    expect(fittingSize(60, 40, 690)).toBe(CAPTION_MIN_PX);
    // It never grows.
    expect(fittingSize(30, 40, 690)).toBe(30);
  });
});

test("a line breaks where it did before, so no word is left alone by the shrinking", () => {
  const words = ["Kubernetes", "restarts", "everything"];
  const asked = captionFontSize(words, CAPTION_ROOM);
  const lineEm = widestLine(words, asked, true);
  const zone = safeZoneFor(["instagram", "youtube_shorts"]);
  const room = 2 * (1080 - zone.right - 510);
  const size = fittingSize(asked, lineEm, room);
  expect(size).toBeLessThan(asked);
  expect(size * lineEm).toBeLessThanOrEqual(room);
  // The same words on the widest line, in the room that shrank with them.
  const pill = (word: string) => textEm(word) + 0.5;
  expect(lineEm).toBeCloseTo(pill("Kubernetes") + 0.25 + pill("restarts"));
  expect((lineEm + 0.25 + pill("everything")) * size).toBeGreaterThan(
    (CAPTION_ROOM * size) / asked,
  );
  // Without pills the words stand closer.
  expect(widestLine(words, asked, false)).toBeLessThan(lineEm);
  expect(widestLine(["a", "b"], 72, false)).toBeCloseTo(
    textEm("a") + 0.25 + textEm("b"),
  );
});
