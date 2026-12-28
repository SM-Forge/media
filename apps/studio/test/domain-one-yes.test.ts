import { describe, expect, test } from "vitest";
import {
  isQuiet,
  standingOf,
  tellingOf,
  type StandingFacts,
} from "../src/domain/one-yes.js";

// V14-6 (#401, ADR-M27): whether a finished video of the Autopilot may go out,
// and when the owner is told. Paris is an hour ahead of UTC in January.

const HOUR = 60 * 60_000;
const paris = (day: number, h: number, m = 0) =>
  Date.UTC(2027, 0, day, h - 1, m);
const posting = { noticeHours: 4, timeZone: "Europe/Paris" };

test.each([
  [21, 59, false],
  [22, 0, true],
  [0, 0, true],
  [6, 59, true],
  [7, 0, false],
  [12, 0, false],
])("at %i:%i it is quiet: %s", (h, m, quiet) => {
  expect(isQuiet("Europe/Paris", paris(6, h, m))).toBe(quiet);
});

describe("when the owner is told", () => {
  const at = (hour: number, quiet = true) => tellingOf(hour, posting, quiet);

  test("the set hours before, or half an hour later at the most", () => {
    expect(at(paris(6, 18))).toEqual({
      at: paris(6, 14),
      until: paris(6, 14, 30),
    });
  });
  test.each([
    ["08:00, told at 04:00 else", paris(6, 8)],
    ["10:59", paris(6, 10, 59)],
    ["02:00, told at 22:00 else", paris(6, 2)],
  ])("the evening before for a post at %s", (_, hour) => {
    expect(at(hour)).toEqual({ at: paris(5, 21, 30), until: paris(5, 22) });
  });
  test("at 11:00 it is told in the morning, at 01:45 before 22:00", () => {
    expect(at(paris(6, 11))).toEqual({
      at: paris(6, 7),
      until: paris(6, 7, 30),
    });
    expect(at(paris(6, 1, 45))).toEqual({
      at: paris(5, 21, 45),
      until: paris(5, 22),
    });
  });
  test("at night too where the owner switched the quiet hours off", () => {
    expect(at(paris(6, 8), false)).toEqual({
      at: paris(6, 4),
      until: paris(6, 4, 30),
    });
  });
});

describe("whether it may go out", () => {
  const hour = paris(6, 18);
  const of = (more: Partial<StandingFacts>, now = hour - 5 * HOUR) =>
    standingOf(
      {
        on: true,
        before: "stop",
        quiet: true,
        posting,
        first: false,
        waits: null,
        yes: null,
        told: null,
        hour,
        ...more,
      },
      now,
    );
  const late = hour - HOUR;

  test.each<[string, Partial<StandingFacts>, number | undefined, object]>([
    [
      "a yes counts over all else",
      { yes: "fits", on: false, waits: "first" },
      undefined,
      { is: "approved" },
    ],
    [
      "a yes about something else",
      { yes: "other", before: "nothing" },
      undefined,
      { is: "waits", why: "changed" },
    ],
    [
      "a promise to wait stays",
      { waits: "first", before: "nothing" },
      undefined,
      { is: "waits", why: "first" },
    ],
    ["switched off", { on: false }, undefined, { is: "waits", why: "off" }],
    [
      "always with a yes",
      { before: "yes" },
      undefined,
      { is: "waits", why: "mode" },
    ],
    [
      "one of the first",
      { first: true, before: "nothing" },
      undefined,
      { is: "waits", why: "first" },
    ],
    ["without asking", { before: "nothing" }, undefined, { is: "free" }],
    ["told", { told: "fits" }, late, { is: "told" }],
    [
      "to be told",
      {},
      undefined,
      { is: "will_tell", at: paris(6, 14), until: paris(6, 14, 30) },
    ],
    ["not told in time", {}, late, { is: "waits", why: "not_told" }],
    [
      "told about something else",
      { told: "other" },
      late,
      { is: "waits", why: "changed" },
    ],
  ])("%s", (_, more, now, is) => {
    expect(of(more, now)).toEqual(is);
  });
});
