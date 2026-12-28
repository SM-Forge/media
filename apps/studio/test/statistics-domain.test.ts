import { middle, timesOf } from "@media/schema";
import { describe, expect, test } from "vitest";
import {
  compare,
  hoursOf,
  lastDays,
  viewsAt,
  viewsPerDay,
} from "../src/domain/statistics.js";

// PRD FR-ST-2: what is said about views, and what is not said.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2027, 0, 1);
/** A post of day `day`, with its views at these ages in days. */
const post = (day: number, views: Record<number, number>) => ({
  postedAt: T0 + day * DAY,
  readings: Object.entries(views)
    .map(([age, v]) => ({ at: T0 + (day + Number(age)) * DAY, views: v }))
    .sort((a, b) => a.at - b.at),
});

test("the middle, and none of nothing", () => {
  expect(middle([])).toBeUndefined();
  expect(middle([9, 1, 2])).toBe(2);
  expect(middle([4, 1, 2, 9])).toBe(3);
  expect(timesOf([{ compared: null }])).toBeUndefined();
});

describe("views at an age", () => {
  test("between the readings around it", () => {
    expect(viewsAt(post(0, { 1: 100, 2.5: 250 }), 2)).toBe(200);
    expect(viewsAt(post(0, { 1.5: 100, 2: 180, 3: 300 }), 2)).toBe(180);
  });
  test("not known when it is not that old, or nothing was read near it", () => {
    expect(viewsAt(post(0, { 1: 100 }), 2)).toBeUndefined();
    expect(viewsAt(post(0, { 1: 100, 5: 900 }), 2)).toBeUndefined();
    expect(viewsAt(post(0, { 7.1: 100 }), 7)).toBeUndefined();
  });
});

describe("against the usual", () => {
  const grown = (at2: number) => ({ 1: at2 / 2, 2: at2, 3: at2 * 2 });
  test("the same age, never the total of an old one against a new one", () => {
    // Nine old videos had 100 views after 2 days, and have many more now.
    const old = Array.from({ length: 9 }, (_, i) =>
      post(i, { ...grown(100), 7: 5_000, 28: 90_000 }),
    );
    const fresh = post(40, { 1: 100, 2: 250 });
    const { compared, measured } = compare([fresh, ...old]);
    expect(measured).toBe(10);
    expect(compared[0]).toEqual({
      days: 2,
      views: 250,
      usual: 100,
      times: 2.5,
      of: 10,
      above: 0,
    });
    expect(compared[1]).toMatchObject({ days: 2, times: 1, above: 1 });
  });
  test("the greatest age that enough of them share", () => {
    const all = Array.from({ length: 10 }, (_, i) => post(i, grown(100)));
    expect(compare(all).compared[0]).toMatchObject({ days: 3, usual: 200 });
  });
  test("fewer than ten say nothing, nor does a usual of zero", () => {
    const nine = Array.from({ length: 9 }, () => post(0, grown(100)));
    expect(compare(nine)).toEqual({
      compared: nine.map(() => null),
      measured: 9,
    });
    const zero = Array.from({ length: 10 }, () => post(0, grown(0)));
    expect(compare(zero).compared).toEqual(zero.map(() => null));
    expect(compare([])).toEqual({ compared: [], measured: 0 });
  });
});

test("the last whole days, on the channel's clock, also when it changes", () => {
  // 2027-03-28: Paris goes from UTC+1 to UTC+2.
  const { days, edges } = lastDays(
    "Europe/Paris",
    Date.UTC(2027, 2, 29, 22, 30),
    3,
  );
  expect(days).toEqual(["2027-03-27", "2027-03-28", "2027-03-29"]);
  expect(edges.map((e) => new Date(e).toISOString())).toEqual([
    "2027-03-26T23:00:00.000Z",
    "2027-03-27T23:00:00.000Z",
    "2027-03-28T22:00:00.000Z",
    "2027-03-29T22:00:00.000Z",
  ]);
});

describe("views per day", () => {
  const edges = (n: number) =>
    Array.from({ length: n + 1 }, (_, i) => T0 + i * DAY);
  test("the difference between readings, spread over the time between them", () => {
    // Read at the end of day 1, then only at the end of day 4.
    expect(viewsPerDay([post(0, { 1: 100, 4: 400 })], edges(5))).toEqual([
      100,
      100,
      100,
      100,
      null,
    ]);
    // Across midnight.
    expect(viewsPerDay([post(0.5, { 1: 100, 2.5: 400 })], edges(3))).toEqual([
      50, 150, 200,
    ]);
  });
  test("a fall is no negative day, and the days still add up to what it has", () => {
    const days = viewsPerDay(
      [post(0, { 1: 100, 2: 90, 3: 120 })],
      edges(3),
    ) as number[];
    expect(days).toEqual([90, 0, 30]);
  });
  test("nothing before the first post, and none after the last reading", () => {
    expect(viewsPerDay([post(1, { 1: 10 })], edges(3))).toEqual([
      null,
      10,
      null,
    ]);
    expect(viewsPerDay([], edges(2))).toEqual([null, null]);
  });
  test("a day is whole once every young post is read; one that is gone holds nothing up", () => {
    const read = post(0, { 1: 10, 2: 20, 3: 30, 4: 40 });
    const later = post(0, { 1: 10, 2: 20, 3: 30 });
    const gone = post(0, { 1: 10 });
    expect(viewsPerDay([read, later], edges(4))).toEqual([20, 20, 20, null]);
    expect(viewsPerDay([read, gone], edges(4))).toEqual([20, 10, 10, 10]);
    // An old one is read once a week.
    const old = post(-40, { 39: 390, 43: 430 });
    expect(viewsPerDay([read, old], edges(4))).toEqual([20, 20, 20, 10]);
  });
});

describe("the posting hours", () => {
  // 2027-01-04 is a Monday. Paris is UTC+1 then.
  const monday = Date.UTC(2027, 0, 4, 17);
  const hours = [
    { time: "18:00", days: [1, 3] },
    { time: "00:05", days: [1] },
  ];
  const at = (from: number, times: number[]) =>
    times.map((k, i) => ({ postedAt: from + i * 7 * DAY, times: k }));
  const of = (videos: { postedAt: number; times: number }[]) =>
    hoursOf({ hours, timeZone: "Europe/Paris" }, videos);
  test("each with its own videos, the best first", () => {
    const got = of([
      ...at(monday + 5 * 60_000, [2, 1.5, 1.4, 0.9, 1.3]),
      ...at(monday + 2 * DAY - 5 * 60_000, [0.5, 0.6, 0.7, 1.2, 0.8]),
      // Five minutes before the first hour of the week.
      { postedAt: Date.UTC(2027, 0, 3, 23, 0), times: 3 },
      // Hours late: for no hour.
      ...at(monday + 3 * HOUR, [9, 9, 9]),
    ]);
    expect(got).toEqual([
      { day: 1, time: "18:00", videos: 5, times: 1.4, stands: "better" },
      { day: 3, time: "18:00", videos: 5, times: 0.7, stands: "worse" },
      { day: 1, time: "00:05", videos: 1, times: null, stands: null },
    ]);
  });
  test("too close, or too mixed, to tell apart", () => {
    expect(of(at(monday, [1, 1.1, 0.9, 1, 1.2]))[0]!.stands).toBeNull();
    expect(of(at(monday, [0.1, 0.2, 1.3, 9, 9]))[0]!.stands).toBeNull();
    expect(of(at(monday, [0.7, 0.8, 0.8, 5, 9]))[0]!.stands).toBeNull();
  });
  test("two hours near each other: the nearer one", () => {
    const near = [
      { time: "18:00", days: [1] },
      { time: "18:30", days: [1] },
    ];
    expect(
      hoursOf({ hours: near, timeZone: "Europe/Paris" }, [
        { postedAt: monday + 32 * 60_000, times: 1 },
      ]).map((s) => [s.time, s.videos]),
    ).toEqual([
      ["18:00", 0],
      ["18:30", 1],
    ]);
  });
});
