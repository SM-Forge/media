// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  PostingPlatform,
  type ChannelNumbers,
  type VideoNumbers,
} from "@media/schema";
import { act } from "react";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { step, video } from "../../src/db/schema.js";
import { ranked, trendOf } from "../../src/web/channel-statistics.js";
import { scale } from "../../src/web/chart.js";
import { PHONE } from "../../src/web/phone.js";
import { stillAt, verdictOf } from "../../src/web/video-statistics.js";
import { startLab } from "../helpers/lab.js";
import {
  addChannel,
  addFollowers,
  addMany,
  addPosted,
  DAY,
  finalStep,
} from "../helpers/statistics-world.js";
import {
  cleanup,
  click,
  link,
  location,
  press,
  render,
  text,
  until,
} from "./harness.js";

// The statistics of a video and of a channel (PRD FR-ST-2) against a real
// Studio: every state of the prototype, and the ones it does not show.

let lab: Awaited<ReturnType<typeof startLab>>;
beforeAll(async () => {
  lab = await startLab();
}, 60_000);
afterAll(() => lab?.stop());
afterEach(async () => {
  await cleanup();
  vi.unstubAllGlobals();
});
const $ = <T extends Element = HTMLElement>(q: string) =>
  document.querySelector<T>(q)!;
const all = (q: string) =>
  [...document.querySelectorAll(q)].map((e) => e.textContent);
const title = () => $(".verdict h2")?.textContent;
const open = (id: string) => render(lab.api, `/videos/${id}?view=statistics`);
const openChannel = (id: string) =>
  render(lab.api, `/channels/${id}?tab=statistics`);

test("enough videos: a video against its usual, scene by scene, with the keyboard", async () => {
  const id = await addChannel(lab.db, "Night Byte");
  await addMany(lab.db, id, 24);
  // Its film was cleaned up: there is no such file.
  const videoId = await addPosted(lab.db, id, {
    title: "The best",
    age: 8,
    times: 2.4,
    final: finalStep(),
  });
  await open(videoId);
  await until(() =>
    expect(title()).toMatch(/^One of your best: about 2\.[45]× the usual$/),
  );
  expect(text()).toContain("Compared after 7 days");
  expect(all(".tile")[0]).toMatch(/after 7 days 2\.\d× this channel’s usual/);
  expect(text()).toContain("does not add them up");
  // The steps show where it is, and that it is none of them.
  expect($(".step.after-steps").getAttribute("aria-current")).toBe("page");
  expect(all(".step.on")).toHaveLength(1);

  // No picture, and everything else.
  await until(() => expect(text()).toContain("have no pictures here"));
  expect($(".scene-box video")).toBeNull();
  const slider = $('.chart-plot[role="slider"]');
  expect(slider.getAttribute("aria-valuetext")).toMatch(
    /^0:00, scene 1: YouTube 100 of 100, Facebook 90 of 100$/,
  );
  await act(async () => slider.focus());
  await press("ArrowRight");
  expect(slider.getAttribute("aria-valuenow")).toBe("1");
  await press("End");
  expect(slider.getAttribute("aria-valuenow")).toBe("42");
  const scenes = document.querySelectorAll(".strip canvas").length;
  expect(scenes).toBeGreaterThan(2);
  expect($(".scene-nav").textContent).toBe(`Scene ${scenes} of ${scenes}`);
  await press("Home");
  await click($('[aria-label="Next scene"]'));
  expect($(".scene-nav").textContent).toBe(`Scene 2 of ${scenes}`);
  expect($(".scene-said").textContent!.length).toBeGreaterThan(5);
  // The same in a table, one row for each scene.
  expect(all(".as-table tbody tr")).toHaveLength(scenes);

  expect($(".big-number").textContent).toContain("45%");
  expect($(".big-number").textContent).toContain("About this channel’s usual");
  const saves = all(".numbers-table tr").find((r) => r?.startsWith("Saves"));
  expect(saves).toBe("Saves31not givennot given");
  // On a phone it scrolls in a box of its own, that the keyboard reaches (L7).
  const box = $('[aria-label="Everything the platforms say"]');
  expect(box.matches('.table-scroll[tabindex="0"]')).toBe(true);
  expect(box.querySelector(".numbers-table")).toBeTruthy();
});

test("too early: nothing is claimed", async () => {
  const id = await addChannel(lab.db, "Early");
  const videoId = await addPosted(lab.db, id, {
    title: "New",
    age: 0.8,
    on: ["instagram", "youtube_shorts"],
    numbers: { instagram: { views: null } },
  });
  await open(videoId);
  await until(() => expect(title()).toBe("Too early to say"));
  expect(text()).toContain("Online for 19 hours");
  expect(all(".tile small")).toEqual([
    "no number yet; it can take 2 days",
    "not online there",
    "views so far, still moving",
  ]);
  expect(text()).toContain("What comes later");
  expect($(".chart")).toBeNull();
});

test("too few to compare, a post that is gone, and numbers from before", async () => {
  const id = await addChannel(lab.db, "Few");
  const older = new Date(Date.now() - 6 * DAY).toISOString();
  const videoId = await addPosted(lab.db, id, {
    title: "Gone",
    age: 9,
    until: 5,
    on: ["facebook"],
    problem: "gone",
    older: { shares: older },
  });
  await open(videoId);
  await until(() => expect(title()).toBe("Too few videos to compare it with"));
  expect(text()).toContain("about 10 videos; 1 has numbers");
  expect($(".post-note").textContent).toMatch(
    /Facebook does not have the post any more\.Its numbers here are from/,
  );
  expect(all(".tile small")[1]).toMatch(/^views on /);
  const shares = all(".numbers-table tr").find((r) => r?.startsWith("Shares"));
  expect(shares).toMatch(/Shares\d+\w{3} \d+ \w{3}/);
});

test.each([
  ["not_found", /Paste the full link, with \/video\/.*vm\.tiktok\.com/],
  ["gone", /Buffer does not list this TikTok post any more/],
  [
    "account_refused",
    /insightsRead; if not, replace the key.*See the accounts/,
  ],
] as const)(
  "TikTok says what Buffer does not tell: %s",
  async (problem, says) => {
    const id = await addChannel(lab.db, `Listed ${problem.replace("_", " ")}`, {
      tiktok: "connected",
    });
    const videoId = await addPosted(lab.db, id, {
      title: problem,
      age: 9,
      on: ["tiktok"],
      problem,
    });
    await open(videoId);
    await until(() => expect($(".post-note").textContent).toMatch(says));
  },
);

const TIKTOK_APP = "TikTok does not give this here. See it in the TikTok app.";
const rowOf = (name: string) =>
  all(".numbers-table tr").find((r) => r?.startsWith(name));

test("TikTok's numbers: not there yet, then what it never gives (FR-ST-1)", async () => {
  const id = await addChannel(lab.db, "Clips", { tiktok: "connected" });
  const fresh = await addPosted(lab.db, id, {
    title: "Fresh",
    age: 0.4,
    on: ["tiktok"],
    numbers: { tiktok: { views: null } },
  });
  await open(fresh);
  await until(() => expect(title()).toBe("Too early to say"));
  expect(all(".tile small").at(-1)).toBe("no number yet; it can take a day");
  // It never tells where they leave, so that is not promised.
  expect(text()).toContain("How it compares with the other videos of Clips");
  expect(text()).not.toContain("here viewers leave");
  await cleanup();

  const videoId = await addPosted(lab.db, id, {
    title: "A week",
    age: 7,
    on: ["tiktok"],
  });
  await open(videoId);
  await until(() => expect(text()).toContain(TIKTOK_APP));
  expect(text()).not.toContain("No platform has told it yet");
  expect(text()).not.toContain("Final count");
  expect(rowOf("Saves")).toBe("Savesnot given");
});

test("TikTok's final count beside the others, and an account lost after it", async () => {
  const id = await addChannel(lab.db, "Final", {
    instagram: "connected",
    youtube_shorts: "connected",
    tiktok: "sign_in",
  });
  const videoId = await addPosted(lab.db, id, {
    title: "Old",
    age: 40,
    on: ["instagram", "youtube_shorts", "tiktok"],
  });
  await open(videoId);
  await until(() =>
    expect(all(".tile small").at(-1)).toBe("views · Final count at 30 days"),
  );
  // Of the other platforms no count is the last one.
  expect(text().match(/Final count/g)).toHaveLength(1);
  expect(text()).not.toContain("Buffer refused");
  expect($(".chart")).toBeTruthy();
  expect(text()).toContain(TIKTOK_APP);
  expect(rowOf("Saves")).toBe("Saves31not givennot given");
  await cleanup();

  // A younger one is still to be read, so the lost account matters.
  const young = await addPosted(lab.db, id, {
    title: "Young",
    age: 9,
    on: ["tiktok"],
  });
  await open(young);
  await until(() =>
    expect($(".post-note")?.textContent).toContain(
      "Buffer refused the key for TikTok.",
    ),
  );
  expect(link("See the accounts")).toBeTruthy();
});

test("every platform has its colour in both themes, and a line of its own", () => {
  const css = readFileSync(
    join(__dirname, "../../src/web/statistics.css"),
    "utf8",
  );
  for (const p of PostingPlatform.options) {
    const name = /\.on-(\w+) \{\s*--on: var\(--on-(\w+)\)/g;
    const its = [...css.matchAll(name)].find((m) => m[1] === p);
    expect(its, p).toBeTruthy();
    expect(css.split(`--on-${its![2]}: #`), p).toHaveLength(3);
    // The first one is the whole line.
    if (p !== "instagram") expect(css).toContain(`.line.on-${p} {`);
  }
});

test("a channel with TikTok: its own tile and line, no followers and no sum", async () => {
  const id = await addChannel(lab.db, "Four", {
    instagram: "connected",
    tiktok: "refused",
  });
  await addMany(lab.db, id, 3, { on: ["instagram", "tiktok"] });
  await addFollowers(lab.db, id, "instagram", [100, 100]);
  await openChannel(id);
  await until(() => expect(text()).toContain("Views per day, last 28 days"));
  expect(all(".tile").at(-1)).toBe("TikTok–followers not given");
  expect(all(".chart-plot, .as-table thead tr").at(-1)).toBe(
    "DayInstagramTikTok",
  );
  expect(text()).toContain("On TikTok a video counts for 30 days");
  expect($(".post-note").textContent).toContain(
    "Buffer cannot reach the TikTok account",
  );
  await cleanup();

  // Without its account there is nothing of TikTok.
  const without = await addChannel(lab.db, "Three", {
    instagram: "connected",
  });
  await addMany(lab.db, without, 3, { on: ["instagram"] });
  await openChannel(without);
  await until(() => expect(text()).toContain("Views per day, last 28 days"));
  expect($(".statistics").textContent).not.toContain("TikTok");
});

test("by hand: without a link, with one but no account, and not out at all", async () => {
  const id = await addChannel(lab.db, "By hand", {});
  const noLink = await addPosted(lab.db, id, {
    title: "No link",
    age: 9,
    on: ["instagram"],
    link: null,
  });
  await open(noLink);
  await until(() => expect(title()).toBe("No numbers yet"));
  expect($(".post-note").textContent).toContain("With its link");
  expect(link("Add its link")!.getAttribute("href")).toContain(
    `video=${noLink}`,
  );
  await cleanup();

  const [v] = await lab.db
    .insert(video)
    .values({
      channelId: id,
      title: "Not out",
      topic: { type: "text", text: "Not out yet" },
      status: "done",
    })
    .returning();
  await lab.db.insert(step).values({ videoId: v!.id, ...finalStep() });
  await open(v!.id);
  await until(() => expect(text()).toContain("Nothing to measure yet"));
  await until(() =>
    expect(text()).toContain("There is no TikTok account, so there are none"),
  );
  await cleanup();

  // The live Studio of today: posts by hand, and no account.
  await openChannel(id);
  await until(() => expect(text()).toContain("No numbers yet"));
  expect(text()).toContain("1 video is online, but no account is connected");
  expect($(".statistics .chart")).toBeNull();
  await click(link("See the accounts"));
  await until(() => expect(location()).toBe(`/channels/${id}?tab=accounts`));
});

test("a channel with enough videos: days, usual, followers and hours", async () => {
  const id = await addChannel(lab.db, "Small Wonders");
  await addMany(lab.db, id, 24);
  const best = await addPosted(lab.db, id, { title: "Ant", age: 12, times: 3 });
  await addFollowers(lab.db, id, "instagram", [100, null, 158]);
  await addFollowers(lab.db, id, "facebook", [null, null]);
  await openChannel(id);
  await until(() => expect(text()).toContain("Views per day, last 28 days"));
  expect(all(".tile small")).toEqual([
    "followers · 58 more in 2 days",
    "followers not given",
    "subscribers: no number yet",
  ]);
  expect(text()).not.toContain("still luck");
  expect(all(".as-table tbody tr")).toHaveLength(28);
  expect(all(".stat-trends li").length).toBeGreaterThan(0);
  const slider = $('.chart-plot[role="slider"]');
  await act(async () => slider.focus());
  await press("Home");
  expect(slider.getAttribute("aria-valuetext")).toMatch(/Instagram [\d,]+/);
  expect(all(".hour-bars li")).toHaveLength(3);
  expect(all(".against li")).toHaveLength(6);
  await click($(".against a"));
  await until(() => expect(location()).toBe(`/videos/${best}?view=statistics`));
});

test("few videos, and an account that is away", async () => {
  const id = await addChannel(lab.db, "Away", {
    instagram: "connected",
    facebook: "sign_in",
  });
  await addMany(lab.db, id, 14, { on: ["instagram"] });
  await addPosted(lab.db, id, {
    title: "Before",
    age: 20,
    until: 5,
    on: ["facebook"],
  });
  await openChannel(id);
  await until(() => expect(text()).toContain("wants you to sign in again"));
  expect(text()).toContain("Nothing is lost");
  expect(text()).toContain("14 videos: most differences are still luck");
  expect(text()).toContain("14 of about 20 videos");
  expect(all(".tile small")[2]).toBe("no account connected");
});

test("a new channel; the sample; and a phone goes from the posts to the numbers", async () => {
  const id = await addChannel(lab.db, "Paper Planes");
  await openChannel(id);
  await until(() => expect(text()).toContain("No numbers yet"));
  expect(link("Set the posting hours")).toBeTruthy();
  await cleanup();

  await lab.api.addSample();
  const sample = (await lab.api.channels()).find((c) => c.sample)!;
  await openChannel(sample.id);
  await until(() => expect(text()).toContain("No numbers in the sample"));
  await cleanup();

  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === PHONE,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  const videoId = await addPosted(lab.db, id, { title: "Out", age: 5 });
  await render(lab.api, `/videos/${videoId}?step=publish_pack`);
  await until(() => expect(link("Statistics")).toBeTruthy());
  await click(link("Statistics"));
  await until(() => expect(title()).toBe("Too few videos to compare it with"));
  expect(link("Statistics")!.getAttribute("aria-current")).toBe("page");
});

const NOW = Date.UTC(2027, 0, 20);
const compared = (times: number, above = 5) => ({
  days: 7,
  views: 1,
  usual: 1,
  times,
  of: 30,
  above,
});
const posts = (...each: Partial<VideoNumbers[number]>[]) =>
  each.map((p) => ({
    platform: "instagram",
    postedAt: new Date(NOW - 9 * DAY).toISOString(),
    readAt: new Date(NOW).toISOString(),
    older: {},
    problem: null,
    compared: null,
    measured: 30,
    usualAfter3s: null,
    numbers: {},
    days: [],
    ...p,
  })) as unknown as VideoNumbers;

test("the one sentence", () => {
  const said = (...each: Partial<VideoNumbers[number]>[]) =>
    verdictOf(posts(...each), NOW).title;
  expect(said({ compared: compared(1.1) })).toBe(
    "About as many views as usual",
  );
  expect(said({ compared: compared(0.5) })).toMatch(/^Fewer views than usual/);
  expect(said({ compared: compared(1.8) })).toMatch(/^More views than usual/);
  expect(said({ compared: compared(3, 0) })).toMatch(/^One of your best/);
  expect(
    said(
      { compared: compared(2) },
      { platform: "facebook", compared: compared(0.4) },
    ),
  ).toBe("More views than usual on Instagram, fewer on Facebook");
  expect(said({})).toBe("It cannot be compared");
  expect(said({ numbers: null, readAt: null })).toBe("No numbers yet");
});

test("the curve between its steps, round scales, trends and the order of videos", () => {
  expect(stillAt([1, 0.5, 0.1], 0.25)).toBeCloseTo(75);
  expect(stillAt([1, 0.5, 0.1], 2)).toBeCloseTo(10);
  expect(scale(0)).toEqual([0, 1]);
  expect(scale(100)).toEqual([0, 25, 50, 75, 100]);
  expect(scale(4_700).at(-1)).toBeGreaterThanOrEqual(4_700);
  const days = (n: number, v: number) => Array<number>(n).fill(v);
  expect(trendOf([...days(14, 10), ...days(14, 12)])).toEqual({
    days: 14,
    change: 20,
  });
  // Yesterday is not whole yet: a day less on both sides, and no fall.
  expect(trendOf([...days(27, 10), null])).toEqual({ days: 13, change: 0 });
  expect(trendOf([...days(20, 0), null, ...days(7, 1)])).toBeUndefined();
  expect(trendOf(days(28, 0))).toBeUndefined();
  const post = (videoId: string, times: number | null) =>
    ({
      videoId,
      title: videoId,
      postedAt: new Date(NOW).toISOString(),
      compared: times === null ? null : compared(times),
    }) as ChannelNumbers["posts"][number];
  expect(
    ranked([post("a", 1), post("b", 2), post("c", null), post("a", 5)]).map(
      (v) => [v.videoId, v.times],
    ),
  ).toEqual([
    ["a", 3],
    ["b", 2],
  ]);
});
