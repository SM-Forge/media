import { describe, expect, test } from "vitest";
import {
  CHANNEL_PLATFORMS,
  obstacles,
  postTexts,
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

  test("a channel can now choose it and V13-1 can read it", () => {
    const platforms = ["instagram", "facebook"];
    expect(ChannelInput.safeParse({ ...channel, platforms }).success).toBe(
      true,
    );
    expect(ChannelSave.safeParse(channel).success).toBe(true);
    expect(ChannelSave.safeParse({ ...channel, platforms }).success).toBe(true);
    expect(CHANNEL_PLATFORMS).toEqual([
      "instagram",
      "facebook",
      "tiktok",
      "youtube_shorts",
    ]);
  });
});

test("only YouTube gets its video early, and only it needs the bytes sent (#365)", () => {
  expect(PostingPlatform.options).toContain("tiktok");
  expect(PLATFORM_CAN.tiktok).toMatchObject({
    cover: null,
    maxSeconds: 600,
    postsPerDay: 15,
    texts: { caption: 2200 },
    maxHashtags: null,
    refuses: "",
  });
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

describe("what stops a platform, before its hour (FR-PO-11)", () => {
  const posts = {
    instagram: { caption: "A caption" },
    facebook: { text: "A text" },
    tiktok: { caption: "A caption" },
    youtube_shorts: { title: "A title", description: "More" },
  };
  const texts = postTexts(posts, ["#a", "#b", "#c"]);
  const fine = { account: "connected" as const, durationMs: 90_000, texts };

  test("nothing: a film of exactly the limit, and an access that ends soon", () => {
    for (const p of PostingPlatform.options) {
      expect(obstacles(p, fine)).toEqual([]);
      expect(obstacles(p, { ...fine, account: "ending" })).toEqual([]);
      // No accounts at all: the owner posts by hand. No film yet: not judged.
      expect(
        obstacles(p, { ...fine, account: undefined, durationMs: null }),
      ).toEqual([]);
    }
  });

  test.each(["off", "sign_in", "refused"] as const)(
    "the account: %s",
    (account) => {
      expect(obstacles("instagram", { ...fine, account })).toEqual([
        { type: "account", state: account },
      ]);
    },
  );

  test("a film over 90 seconds stops Facebook, and only Facebook", () => {
    const long = { ...fine, durationMs: 90_001 };
    expect(obstacles("facebook", long)).toEqual([
      { type: "film", seconds: 90.001, max: 90 },
    ]);
    expect(obstacles("instagram", long)).toEqual([]);
    expect(obstacles("youtube_shorts", long)).toEqual([]);
  });

  test("a text that is missing, too long, or holds what YouTube refuses", () => {
    const some = texts.filter((t) => t.platform !== "facebook");
    expect(obstacles("facebook", { ...fine, texts: some })).toEqual([
      { type: "no_text" },
    ]);
    const youtube = postTexts(
      {
        ...posts,
        youtube_shorts: { title: "x".repeat(103), description: "a < b" },
      },
      ["#a"],
    );
    expect(obstacles("youtube_shorts", { ...fine, texts: youtube })).toEqual([
      { type: "too_long", field: "title", over: 3 },
      { type: "refused_characters", field: "description" },
    ]);
  });
});
