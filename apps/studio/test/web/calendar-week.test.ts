import type { CalendarPost } from "@media/schema";
import { describe, expect, test } from "vitest";
import {
  addDays,
  dateOf,
  dayOf,
  freeDay,
  mondayOf,
  outings,
  shortDay,
  slotOn,
  stateOf,
  timeOf,
  weekLabel,
} from "../../src/web/calendar-week.js";

// V12-10: the days of the calendar, in the browser's own time zone.
const local = (text: string) => new Date(text);
const post = (over: Partial<CalendarPost>): CalendarPost => ({
  videoId: "v1",
  channelId: "c1",
  title: "Git stash",
  thumbnailAssetId: null,
  platform: "instagram",
  plannedAt: local("2026-12-24T18:30").toISOString(),
  postedAt: null,
  link: null,
  state: "hand",
  approvedAt: null,
  obstacle: null,
  problem: null,
  stuck: false,
  left: null,
  ...over,
});

describe("weeks", () => {
  test("a week starts on Monday, whatever the day", () => {
    for (const day of [
      "2026-12-21T00:00",
      "2026-12-24T11:20",
      "2026-12-27T23:59",
    ])
      expect(dayOf(mondayOf(local(day)))).toBe("2026-12-21");
    // The clocks change on 29 March 2026 in Europe: still seven days.
    expect(dayOf(addDays(local("2026-03-23T00:00"), 7))).toBe("2026-03-30");
  });

  test("its label says the month and the year only where they change", () => {
    const label = (day: string) => weekLabel(dateOf(day)!);
    expect(label("2026-12-21")).toBe("21 – 27 Dec 2026");
    expect(label("2026-11-30")).toBe("30 Nov – 6 Dec 2026");
    expect(label("2026-12-28")).toBe("28 Dec 2026 – 3 Jan 2027");
    expect(shortDay(dateOf("2026-12-24")!)).toBe("Thu 24 Dec");
  });

  test("a day that does not exist is no date", () => {
    for (const bad of ["2026-02-30", "24/12/2026", "", 3, undefined])
      expect(dateOf(bad)).toBeUndefined();
  });
});

describe("where a post lands", () => {
  const slot = (day: string, now: string) => {
    const at = slotOn(dateOf(day)!, local(now));
    return `${dayOf(at)} ${timeOf(at)}`;
  };
  test("at the usual time, or the next half hour when that is gone today", () => {
    expect(slot("2026-12-25", "2026-12-24T20:00")).toBe("2026-12-25 18:30");
    expect(slot("2026-12-24", "2026-12-24T11:20")).toBe("2026-12-24 18:30");
    expect(slot("2026-12-24", "2026-12-24T19:10")).toBe("2026-12-24 19:30");
    expect(slot("2026-12-24", "2026-12-24T19:40")).toBe("2026-12-24 20:00");
    expect(slot("2026-12-24", "2026-12-24T23:45")).toBe("2026-12-24 23:59");
  });

  test("on the first free day to come of the week on screen", () => {
    const now = local("2026-12-24T11:20");
    const free = (monday: string, taken: string[]) =>
      dayOf(
        freeDay(
          dateOf(monday)!,
          outings(
            taken.map((d) =>
              post({ plannedAt: local(`${d}T09:00`).toISOString() }),
            ),
          ),
          now,
        ),
      );
    expect(free("2026-12-21", [])).toBe("2026-12-25");
    expect(free("2026-12-21", ["2026-12-25"])).toBe("2026-12-26");
    expect(free("2026-12-21", ["2026-12-25", "2026-12-26", "2026-12-27"])).toBe(
      "2026-12-25",
    );
    expect(free("2026-12-14", [])).toBe("2026-12-25");
  });
});

test("one card per video and time, and what it says", () => {
  const now = local("2026-12-24T19:00").getTime();
  const out = { postedAt: local("2026-12-24T18:40").toISOString() };
  const later = local("2026-12-25T09:00").toISOString();
  const say = (...posts: CalendarPost[]) =>
    outings(posts).map((o) => stateOf(o, now).text);
  expect(say(post({}), post({ platform: "tiktok" }))).toEqual(["Post it now"]);
  expect(say(post(out), post({ platform: "tiktok" }))).toEqual([
    "1 of 2 posted",
  ]);
  expect(
    say(post(out), post({ platform: "tiktok", plannedAt: later })),
  ).toEqual(["Posted", "Planned"]);
});
