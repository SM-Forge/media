import type { VideoSummary } from "@media/schema";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  askedByCard,
  isNews,
  nightTitle,
  type NightVideo,
} from "../../src/web/night.js";
import { nextAt, startsShort, startsWhen } from "../../src/web/start-hour.js";

// V12-66 (FR-PL-12): the hour as the owner says it, on the clock of the
// browser; around midnight and around a change of the clocks.

const zone = process.env.TZ;
beforeEach(() => {
  process.env.TZ = "Europe/Paris";
});
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});
const utc = (iso: string) => new Date(`${iso}:00Z`);
const next = (time: string, now: Date) => nextAt(time, now)?.toISOString();

describe("the next time a clock shows an hour", () => {
  test("today, or tomorrow once it has passed", () => {
    const evening = utc("2026-12-27T20:00"); // 21:00 in Paris
    expect(next("23:00", evening)).toBe("2026-12-27T22:00:00.000Z");
    expect(next("20:59", evening)).toBe("2026-12-28T19:59:00.000Z");
    // Its own minute has begun: that is not a time to come.
    expect(next("21:00", evening)).toBe("2026-12-28T20:00:00.000Z");
  });

  test("just after midnight, seen from both sides of it", () => {
    const before = utc("2026-12-31T22:50"); // 23:50 on the last day of the year
    const at = nextAt("00:10", before)!;
    expect(at.toISOString()).toBe("2026-12-31T23:10:00.000Z");
    expect(startsWhen(at, before)).toBe("tomorrow (Friday) at 00:10");
    expect(startsShort(at, before)).toBe("Starts tomorrow, 00:10");
    const after = utc("2026-12-31T23:05");
    expect(nextAt("00:10", after)).toEqual(at);
    expect(startsWhen(at, after)).toBe("today at 00:10");
  });

  test("the night the clocks go forward: 23:00 stays 23:00, 02:30 is 03:30", () => {
    // 28 March 2027, 02:00 becomes 03:00.
    const now = utc("2027-03-27T22:30"); // 23:30 the evening before
    const skipped = nextAt("02:30", now)!;
    expect(skipped.toISOString()).toBe("2027-03-28T01:30:00.000Z");
    // The page says the hour it really is.
    expect(startsWhen(skipped, now)).toBe("tomorrow (Sunday) at 03:30");
    expect(next("23:00", now)).toBe("2027-03-28T21:00:00.000Z");
  });

  test("the night the clocks go back: the first 02:30 to come", () => {
    // 25 October 2026, 03:00 becomes 02:00.
    expect(next("02:30", utc("2026-10-24T21:00"))).toBe(
      "2026-10-25T00:30:00.000Z",
    );
    // Between the two, the second one is still to come today.
    expect(next("02:30", utc("2026-10-25T00:45"))).toBe(
      "2026-10-25T01:30:00.000Z",
    );
    expect(next("02:30", utc("2026-10-25T01:45"))).toBe(
      "2026-10-26T01:30:00.000Z",
    );
    expect(next("23:00", utc("2026-10-24T21:30"))).toBe(
      "2026-10-25T22:00:00.000Z",
    );
  });

  test("no time is no hour", () => {
    for (const time of ["", "24:00", "7:00", "23:60", "soon"])
      expect(nextAt(time, new Date())).toBeUndefined();
  });
});

test("another day is named, and an hour that came is a moment away", () => {
  const now = utc("2026-12-27T20:00");
  const later = utc("2026-12-30T22:00");
  expect(startsWhen(later, now)).toBe("on Wednesday 30 December at 23:00");
  expect(startsShort(later, now)).toBe("Starts 30 Dec, 23:00");
  expect(startsShort(utc("2026-12-27T22:00"), now)).toBe("Starts today, 23:00");
  expect(startsWhen(now, now)).toBe("in a moment");
  expect(startsShort(now, now)).toBe("Starts in a moment");
});

const of = (startAt: string, step: Partial<VideoSummary["step"]> = {}) =>
  ({
    status: "in_progress",
    startAt: utc(startAt).toISOString(),
    step: { id: "s", kind: "final", status: "waiting_owner", ...step },
  }) as unknown as NightVideo;

test("the card is called what it is: last night, today, or the night it was", () => {
  const morning = utc("2026-12-28T07:00");
  const late = of("2026-12-27T22:00"); // 23:00
  const early = of("2026-12-27T23:30"); // 00:30
  expect(nightTitle([late], morning)).toBe("Made last night");
  expect(nightTitle([late, early], morning)).toBe("Made last night");
  expect(nightTitle([late], utc("2026-12-27T22:50"))).toBe("Made today");
  for (const v of [late, early])
    expect(nightTitle([v], utc("2026-12-29T07:00"))).toBe(
      "Made in the night of Sunday 27 December",
    );
});

test("what is new in the card, and what only the list asks", () => {
  const none = new Set<string>();
  const ready = of("2026-12-27T22:00");
  expect(isNews(ready, none)).toBe(true);
  expect(isNews(ready, new Set(["s:waiting_owner"]))).toBe(false);
  // It failed, was looked at, tried again, and is ready now.
  expect(isNews(ready, new Set(["s:failed"]))).toBe(true);
  expect(isNews(of("2026-12-27T22:00", { status: "running" }), none)).toBe(
    false,
  );
  const stopped = of("2026-12-27T22:00", {
    status: "failed",
    failure: "cancelled",
  });
  expect([askedByCard(stopped), isNews(stopped, none)]).toEqual([true, false]);
  expect(askedByCard(of("2026-12-27T22:00", { kind: "publish_pack" }))).toBe(
    false,
  );
});
