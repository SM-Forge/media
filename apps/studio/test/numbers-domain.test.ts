import type { PostNumbers } from "@media/schema";
import { describe, expect, test } from "vitest";
import { nextOfAll, nextReading, withOlder } from "../src/domain/numbers.js";

// PRD FR-ST-1, ADR-M22: when a post is read, and what becomes of old numbers.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe("when a post is read again", () => {
  test("every 3 hours for two days, daily for four weeks, then weekly, then monthly, for a year", () => {
    const after = (age: number) => nextReading(0, age);
    expect(after(-HOUR)).toBe(3 * HOUR);
    expect(after(0)).toBe(3 * HOUR);
    expect(after(2 * DAY - 1)).toBe(2 * DAY);
    expect(after(2 * DAY)).toBe(3 * DAY);
    expect(after(28 * DAY)).toBe(35 * DAY);
    expect(after(91 * DAY)).toBe(120 * DAY);
    expect(after(360 * DAY)).toBeNull();
    expect(after(400 * DAY)).toBeNull();
  });

  test("it does not drift, and what was missed is not made up for", () => {
    expect(nextReading(5, 5 * DAY + HOUR)).toBe(6 * DAY + 5);
    expect(nextReading(5, 9 * DAY + 20 * HOUR)).toBe(10 * DAY + 5);
  });
});

test("an account that is read as a whole: the same hour each day, never twice within half a day", () => {
  expect(nextOfAll(5, 5)).toBe(DAY + 5);
  expect(nextOfAll(5, 9 * HOUR)).toBe(DAY + 5);
  // After a sleep.
  expect(nextOfAll(0, 3 * DAY + HOUR)).toBe(4 * DAY);
  expect(nextOfAll(0, 3 * DAY + 13 * HOUR)).toBe(5 * DAY);
});

describe("a number that is not given any more", () => {
  const numbers = (more: Partial<PostNumbers>): PostNumbers => ({
    views: null,
    likes: null,
    comments: null,
    shares: null,
    saves: null,
    averageWatchMs: null,
    after3s: null,
    watching: null,
    final: false,
    ...more,
  });
  const readAt = new Date(DAY);

  test("the first answer is taken as it is", () => {
    const first = numbers({ views: 0 });
    expect(withOlder(null, first)).toEqual({ numbers: first, older: {} });
  });

  test("it stays with the time it is from; a zero or a smaller number replaces it", () => {
    const before = {
      numbers: numbers({ views: 9, likes: 4, saves: 2, final: true }),
      readAt,
      older: { saves: "2027-01-01T00:00:00.000Z" },
    };
    expect(withOlder(before, numbers({ views: 0 }))).toEqual({
      numbers: numbers({ views: 0, likes: 4, saves: 2 }),
      older: {
        likes: readAt.toISOString(),
        saves: "2027-01-01T00:00:00.000Z",
      },
    });
    expect(
      withOlder(before, numbers({ views: 9, likes: 5, saves: 3 })).older,
    ).toEqual({});
  });
});
