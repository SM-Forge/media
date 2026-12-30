import { phaseOf, type PostState, type PostText } from "@media/schema";
import { describe, expect, test } from "vitest";
import { hoursBetween, whatGoes } from "../src/domain/posting.js";

// V13-4 (PRD FR-PO-3, FR-PO-4, FR-PO-11): when a channel posts, what of a
// video goes out, and what a post is at a moment.

const every = [1, 2, 3, 4, 5, 6, 7];
const between = (
  timeZone: string,
  times: string[],
  from: string,
  to: string,
  days = every,
) =>
  hoursBetween(
    { timeZone, hours: times.map((time) => ({ time, days })) },
    Date.parse(from),
    Date.parse(to),
  ).map((ms) => new Date(ms).toISOString().replace(":00.000Z", "Z"));

describe("the hours of a channel", () => {
  test("on their days, in order, each once, from the start until just before the end", () => {
    // Wed 6 January 2027.
    const hours = [
      { time: "18:00", days: [1, 3, 5] },
      { time: "11:00", days: [6, 7] },
      { time: "18:00", days: [3] },
    ];
    const all = (from: string, to: string) =>
      hoursBetween(
        { hours, timeZone: "Europe/Paris" },
        Date.parse(from),
        Date.parse(to),
      ).map((ms) => new Date(ms).toISOString());
    expect(all("2027-01-06T17:00:00Z", "2027-01-11T17:00:00Z")).toEqual([
      "2027-01-06T17:00:00.000Z",
      "2027-01-08T17:00:00.000Z",
      "2027-01-09T10:00:00.000Z",
      "2027-01-10T10:00:00.000Z",
    ]);
    expect(all("2027-01-06T17:00:01Z", "2027-01-07T00:00:00Z")).toEqual([]);
  });

  test("the day is the channel's, also far from Greenwich", () => {
    const monday = (zone: string) =>
      between(zone, ["09:00"], "2027-01-03T00:00Z", "2027-01-06T00:00Z", [1]);
    expect(monday("Pacific/Kiritimati")).toEqual(["2027-01-03T19:00Z"]);
    expect(monday("Pacific/Pago_Pago")).toEqual(["2027-01-04T20:00Z"]);
  });

  test("an hour stays the same on the clock when the clocks change", () => {
    // Paris: forward on 28 March 2027, back on 31 October 2027.
    expect(
      between(
        "Europe/Paris",
        ["18:00"],
        "2027-03-27T00:00Z",
        "2027-03-29T00:00Z",
      ),
    ).toEqual(["2027-03-27T17:00Z", "2027-03-28T16:00Z"]);
    expect(
      between(
        "Europe/Paris",
        ["18:00"],
        "2027-10-30T00:00Z",
        "2027-11-01T00:00Z",
      ),
    ).toEqual(["2027-10-30T16:00Z", "2027-10-31T17:00Z"]);
  });

  test("an hour that does not exist comes as long after the change, once", () => {
    const day = (...times: string[]) =>
      between("Europe/Paris", times, "2027-03-28T00:00Z", "2027-03-28T10:00Z");
    // 02:30 is 03:30 that day.
    expect(day("02:30")).toEqual(["2027-03-28T01:30Z"]);
    expect(day("02:30", "03:30")).toEqual(["2027-03-28T01:30Z"]);
    expect(day("01:59", "03:00")).toEqual([
      "2027-03-28T00:59Z",
      "2027-03-28T01:00Z",
    ]);
    // New York, 14 March 2027.
    expect(
      between(
        "America/New_York",
        ["02:30"],
        "2027-03-14T00:00Z",
        "2027-03-15T00:00Z",
      ),
    ).toEqual(["2027-03-14T07:30Z"]);
  });

  test("an hour that comes twice is the first one, and only that", () => {
    expect(
      between(
        "Europe/Paris",
        ["02:30"],
        "2027-10-30T12:00Z",
        "2027-10-31T12:00Z",
      ),
    ).toEqual(["2027-10-31T00:30Z"]);
    // New York, 7 November 2027.
    expect(
      between(
        "America/New_York",
        ["01:30"],
        "2027-11-07T00:00Z",
        "2027-11-08T00:00Z",
      ),
    ).toEqual(["2027-11-07T05:30Z"]);
  });

  test("every day of a year has its hour once, in zones that change and one that does not", () => {
    for (const zone of ["Europe/Paris", "Australia/Lord_Howe", "UTC"])
      expect(
        between(zone, ["02:15"], "2027-01-02T00:00Z", "2028-01-02T00:00Z"),
      ).toHaveLength(365);
  });
});

describe("where a finished video goes", () => {
  const text = (platform: PostText["platform"], field: string): PostText => ({
    platform,
    field,
    limit: 100,
    body: "Hi",
    tail: "",
    file: { path: "x", text: "Hi" },
  });
  const texts = [
    text("instagram", "caption"),
    text("facebook", "text"),
    text("youtube_shorts", "title"),
  ];
  const all = ["instagram", "tiktok", "youtube_shorts"] as const;

  test("with an account by the Studio, else by hand", () => {
    expect(
      whatGoes({ platforms: all, accounts: new Map(), durationMs: 1, texts }),
    ).toEqual({
      studio: [],
      hand: ["instagram", "youtube_shorts", "tiktok"],
      stopped: [],
    });
    // Facebook has an account and is not on the channel's list: it gets nothing (FR-PO-12).
    expect(
      whatGoes({
        platforms: ["instagram", "tiktok", "youtube_shorts"],
        accounts: new Map([
          ["facebook", "connected"],
          ["youtube_shorts", "connected"],
        ]),
        durationMs: 1,
        texts,
      }),
    ).toEqual({
      studio: ["youtube_shorts"],
      hand: ["instagram", "tiktok"],
      stopped: [],
    });
  });

  test("FR-PO-3: an existing hand post takes precedence over a later account", () => {
    const video = {
      platforms: all,
      accounts: new Map([["tiktok", "connected"]] as const),
      durationMs: 1,
      texts: [...texts, text("tiktok", "caption")],
    };
    expect(whatGoes(video).studio).toEqual(["tiktok"]);
    expect(whatGoes({ ...video, byHand: ["tiktok"] })).toEqual({
      studio: [],
      hand: ["instagram", "youtube_shorts", "tiktok"],
      stopped: [],
    });
  });
  test("what stops one platform does not stop the others", () => {
    expect(
      whatGoes({
        platforms: ["instagram", "facebook", "youtube_shorts"],
        accounts: new Map([
          ["instagram", "sign_in"],
          ["facebook", "connected"],
          ["youtube_shorts", "connected"],
        ]),
        durationMs: 94_000,
        texts,
      }),
    ).toEqual({
      studio: ["youtube_shorts"],
      hand: [],
      stopped: [
        { platform: "instagram", what: { type: "account", state: "sign_in" } },
        { platform: "facebook", what: { type: "film", seconds: 94, max: 90 } },
      ],
    });
  });
});

test("what a post is now", () => {
  const HOUR = 3_600_000;
  const at = Date.UTC(2027, 0, 6, 18);
  const phase = (
    state: PostState,
    hours: number,
    more: Partial<Parameters<typeof phaseOf>[1]> = {},
    own: { postedAt?: string; approvedAt?: string } = {},
  ) =>
    phaseOf(
      {
        state,
        plannedAt: new Date(at).toISOString(),
        postedAt: null,
        approvedAt: null,
        ...own,
      },
      {
        before: "nothing",
        noticeHours: 4,
        lateHours: 3,
        paused: false,
        stopped: false,
        ...more,
      },
      at + hours * HOUR,
    );
  const yes = { before: "yes" } as const;
  const stop = { before: "stop" } as const;
  expect(phase("planned", 9, {}, { postedAt: "x" })).toBe("posted");
  expect([phase("hand", -1), phase("hand", 0)]).toEqual(["hand", "due"]);
  for (const s of ["failed", "ask", "sending", "stopped"] as const)
    expect(phase(s, -1, { paused: true })).toBe(s);
  expect(phase("planned", -1)).toBe("planned");
  expect(phase("handed", -1)).toBe("handed");
  expect([phase("planned", 3), phase("planned", 3.1)]).toEqual(["late", "ask"]);
  // A platform that has it publishes it itself.
  expect(phase("handed", 9)).toBe("late");
  expect(phase("planned", -1, { ...yes, stopped: true })).toBe("held");
  expect(phase("handed", -1, { paused: true })).toBe("held");
  expect(phase("planned", -1, yes)).toBe("yes");
  expect(phase("planned", -1, yes, { approvedAt: "x" })).toBe("planned");
  expect([phase("planned", -4.1, stop), phase("planned", -4, stop)]).toEqual([
    "planned",
    "stop",
  ]);
});
