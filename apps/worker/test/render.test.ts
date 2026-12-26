import { describe, expect, test } from "vitest";
import { browsersFor, filmParts } from "../src/index.js";

// V12-38: one tab per browser, and every frame of the film drawn once.
describe("the parts of a film", () => {
  test("half the cores draw, four browsers at most and one at least", () => {
    expect([1, 2, 4, 8, 10, 64].map(browsersFor)).toEqual([1, 1, 2, 4, 4, 4]);
  });

  test("the parts follow each other over the whole film", () => {
    expect(filmParts(1763, 4)).toEqual({
      size: 441,
      ranges: [
        [0, 440],
        [441, 881],
        [882, 1322],
        [1323, 1762],
      ],
    });
  });

  test.each([1, 2, 3, 5, 7, 9, 60, 1801, 5400])(
    "%i frames are each drawn once, by any number of browsers",
    (frames) => {
      for (const browsers of [1, 2, 3, 4]) {
        const { size, ranges } = filmParts(frames, browsers);
        expect(ranges.length).toBeLessThanOrEqual(browsers);
        expect(
          ranges.flatMap(([first, last]) =>
            Array.from({ length: last - first + 1 }, (_, i) => first + i),
          ),
        ).toEqual(Array.from({ length: frames }, (_, i) => i));
        // Joining the parts relies on it.
        for (const [first, last] of ranges.slice(0, -1))
          expect(last - first + 1).toBe(size);
      }
    },
  );
});
