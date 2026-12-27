import { describe, expect, test } from "vitest";
import {
  CHANNEL_PLATFORMS,
  ChannelInput,
  ChannelSave,
  DEFAULT_POSTING,
  PLATFORM_CAN,
  Platform,
  PostNumbers,
  PostingPlatform,
  PostingSettings,
  safeZoneFor,
} from "../src/index.js";
import { channelInput } from "./fixtures.js";

// V13-1 (PRD FR-PO-*): the words of posting, and Facebook as a platform.

const channel = channelInput();

describe("Facebook is a platform", () => {
  test("it changes the margins of no video", () => {
    for (const p of Platform.options.filter((x) => x !== "facebook"))
      expect(safeZoneFor([p, "facebook"])).toEqual(safeZoneFor([p]));
    expect(safeZoneFor(["facebook"])).toEqual(safeZoneFor([]));
  });

  test("a stored channel can have it, but nobody can choose it yet", () => {
    const platforms = ["instagram", "facebook"];
    expect(ChannelInput.safeParse({ ...channel, platforms }).success).toBe(
      true,
    );
    expect(ChannelSave.safeParse(channel).success).toBe(true);
    expect(ChannelSave.safeParse({ ...channel, platforms }).success).toBe(
      false,
    );
    expect(CHANNEL_PLATFORMS).toEqual([
      "instagram",
      "tiktok",
      "youtube_shorts",
    ]);
  });
});

test("only YouTube gets its video early, and only it needs the bytes sent (#365)", () => {
  expect(PostingPlatform.options).not.toContain("tiktok");
  for (const p of PostingPlatform.options) {
    expect(PLATFORM_CAN[p].early).toBe(p === "youtube_shorts");
    expect(PLATFORM_CAN[p].film === "upload").toBe(p === "youtube_shorts");
  }
});

describe("the posting settings of a channel", () => {
  const ok = (change: object) =>
    PostingSettings.safeParse({ ...DEFAULT_POSTING, ...change }).success;

  test("by default it waits for a yes, up to 3 hours late, with the AI label", () => {
    expect(PostingSettings.parse(DEFAULT_POSTING)).toMatchObject({
      hours: [],
      before: "yes",
      lateHours: 3,
      aiLabel: true,
      paused: false,
    });
  });

  test("hours are on the clock of a real time zone", () => {
    expect(
      ok({
        timeZone: "Europe/Paris",
        hours: [{ time: "18:00", days: [1, 3, 5] }],
      }),
    ).toBe(true);
    expect(ok({ timeZone: "Europe/Nowhere" })).toBe(false);
    for (const hour of [
      { time: "24:00", days: [1] },
      { time: "8:00", days: [1] },
      { time: "18:00", days: [] },
      { time: "18:00", days: [1, 1] },
      { time: "18:00", days: [0] },
    ])
      expect(ok({ hours: [hour] })).toBe(false);
  });
});

test("a number a platform does not give is null, never left out", () => {
  const none = {
    views: null,
    likes: null,
    comments: null,
    shares: null,
    saves: null,
    averageWatchMs: null,
    after3s: null,
    watching: null,
    final: false,
  };
  expect(PostNumbers.safeParse(none).success).toBe(true);
  expect(PostNumbers.safeParse({ ...none, saves: undefined }).success).toBe(
    false,
  );
});
