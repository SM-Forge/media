import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { runMigrations } from "../src/db/migrate.js";
import { account, post } from "../src/db/schema.js";
import {
  numbersOfChannel,
  numbersOfVideo,
} from "../src/posting/numbers-read.js";
import { freshDatabase } from "./helpers/db.js";
import {
  addChannel,
  addMany,
  addPosted,
  ALL,
  DAY,
} from "./helpers/statistics-world.js";

// PRD FR-ST-2, on the stored numbers: what is compared with what.

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let db: Awaited<ReturnType<typeof freshDatabase>>["database"]["db"];
beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  db = fresh.database.db;
});
afterAll(() => fresh?.drop());

test("a new video is compared at its own age, on each platform by itself", async () => {
  const id = await addChannel(db, "Enough");
  await addMany(db, id, 24);
  // Its total is far under theirs, and yet it does twice as well.
  const fresh = await addPosted(db, id, {
    title: "New",
    age: 2.1,
    times: { instagram: 2, facebook: 1, youtube_shorts: 0.5 },
  });
  const posts = await numbersOfVideo(db, fresh);
  const of = Object.fromEntries(posts.map((p) => [p.platform, p]));
  for (const [p, times] of [
    ["instagram", 2],
    ["facebook", 1],
    ["youtube_shorts", 0.5],
  ] as const) {
    expect(of[p]!.compared).toMatchObject({ days: 2, of: 25 });
    expect(of[p]!.compared!.times).toBeCloseTo(times, 1);
    expect(of[p]!.measured).toBe(25);
  }
  expect(of.instagram!.usualAfter3s).toBeCloseTo(0.55);
  expect(of.youtube_shorts!.usualAfter3s).toBeNull();

  const all = await numbersOfChannel(db, id);
  expect(all).toMatchObject({ measured: 25, timeZone: "Europe/Paris" });
  expect(all.posts.find((p) => p.videoId === fresh)!.compared).toEqual(
    of[all.posts.find((p) => p.videoId === fresh)!.platform]!.compared,
  );
  // An old one against the others of 28 days.
  expect(all.posts.at(-1)!.compared).toMatchObject({ days: 28 });
  expect(all.days).toHaveLength(28);
  for (const p of ALL) expect(all.views[p]).toHaveLength(28);
  expect(all.views.instagram!.slice(0, 20).every((v) => v! > 0)).toBe(true);
  expect(all.hours).toHaveLength(3);
});

test("FR-ST-1: TikTok stays out until connected, and readings survive disconnect", async () => {
  const id = await addChannel(db, "Clips", {});
  const hand = await addPosted(db, id, {
    title: "By hand",
    age: 1,
    on: ["tiktok"],
    link: null,
  });
  expect(await numbersOfVideo(db, hand)).toEqual([]);
  expect((await numbersOfChannel(db, id)).posts).toEqual([]);
  const other = await addChannel(db, "More clips", { tiktok: "connected" });
  const out = await addPosted(db, other, {
    title: "Out",
    age: 3,
    on: ["tiktok"],
  });
  const before = await numbersOfVideo(db, out);
  expect(before).toMatchObject([
    {
      platform: "tiktok",
      numbers: { views: 1200, saves: null, watching: null },
    },
  ]);
  await db.delete(account).where(eq(account.channelId, other));
  expect(await numbersOfVideo(db, out)).toMatchObject([
    { platform: "tiktok", problem: "off", numbers: before[0]!.numbers },
  ]);
});
test("the days add up to what the posts have", async () => {
  const id = await addChannel(db, "Adds up");
  await addPosted(db, id, { title: "One", age: 9, on: ["facebook"] });
  const { posts, views, days } = await numbersOfChannel(db, id);
  const sum = views.facebook!.reduce<number>((a, v) => a + (v ?? 0), 0);
  // Today is no whole day yet.
  expect(sum).toBeLessThanOrEqual(posts[0]!.numbers!.views! + days.length);
  expect(sum).toBeGreaterThan(posts[0]!.numbers!.views! * 0.95);
  expect(views).not.toHaveProperty("instagram");
});

test("another account has other viewers: its posts are not the usual", async () => {
  const id = await addChannel(db, "Moved");
  await addMany(db, id, 10, { on: ["facebook"] });
  expect((await numbersOfChannel(db, id)).measured).toBe(10);
  await db
    .update(account)
    .set({ externalId: "another" })
    .where(eq(account.channelId, id));
  const now = await numbersOfChannel(db, id);
  expect(now).toMatchObject({ measured: 0, views: {} });
  expect(now.posts.every((p) => p.compared === null)).toBe(true);
  // Disconnected, what is known of the last one stays.
  await db.delete(account).where(eq(account.channelId, id));
  expect((await numbersOfChannel(db, id)).measured).toBe(10);
});

test("a post marked as out anew leaves its old readings behind", async () => {
  const id = await addChannel(db, "Again");
  const videoId = await addPosted(db, id, {
    title: "Twice",
    age: 9,
    on: ["facebook"],
  });
  await db
    .update(post)
    .set({ postedAt: new Date(Date.now() - 3 * DAY) })
    .where(eq(post.videoId, videoId));
  const { views } = await numbersOfChannel(db, id);
  expect(views.facebook!.slice(0, 20).every((v) => v === null)).toBe(true);
  expect(views.facebook!.every((v) => v === null || v >= 0)).toBe(true);
});

test("nothing out, and nothing there", async () => {
  const id = await addChannel(db, "Empty", {}, []);
  expect(await numbersOfChannel(db, id)).toMatchObject({
    accounts: [],
    posts: [],
    views: {},
    hours: [],
    measured: 0,
  });
  await expect(numbersOfVideo(db, randomUUID())).rejects.toThrow("unknown");
});
