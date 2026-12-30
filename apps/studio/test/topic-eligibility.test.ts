import { DEFAULT_DISCOVERY } from "@media/schema";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { topicFacts } from "../src/autopilot/topics.js";
import { autopilotDecision } from "../src/db/autopilot.js";
import { runMigrations } from "../src/db/migrate.js";
import {
  channel,
  channelDiscovery,
  trendScan,
  trendTopic,
} from "../src/db/schema.js";
import { topicEligible, topicVisible } from "../src/trends/eligibility.js";
import { TrendService } from "../src/trends/service.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

// V15-05 (#442): the channel's two windows of days over its topics.

const DAY = 86_400_000;
const NOW = new Date("2027-03-04T21:00:00Z");
const ahead = new Date(NOW.getTime() + DAY);

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let trends: TrendService;
let channelId: string;
let scanId: string;
let rank = 0;
const db = () => fresh.database.db;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  trends = new TrendService(
    db(),
    { send: async () => "job", cancel: async () => {} },
    () => NOW,
  );
}, 60_000);
afterAll(async () => {
  await fresh?.drop();
});
beforeEach(async () => {
  await db().delete(channel);
  const [c] = await db()
    .insert(channel)
    .values({ ...channelInput("windows"), topicSources: [] })
    .returning();
  channelId = c!.id;
  const [scan] = await db()
    .insert(trendScan)
    .values({
      channelId,
      date: "2027-03-04",
      status: "done",
      input: {} as never,
    })
    .returning();
  scanId = scan!.id;
});

async function topic(
  title: string,
  age: number,
  status: "new" | "used" | "dismissed" = "new",
) {
  const [row] = await db()
    .insert(trendTopic)
    .values({
      scanId,
      channelId,
      rank: ++rank,
      title,
      url: "https://example.org/a",
      source: { type: "hacker_news" },
      signal: "",
      score: 90,
      why: "w",
      angle: "a",
      keys: [`title:${title}`],
      status,
      createdAt: new Date(NOW.getTime() - age * DAY),
    })
    .returning();
  return row!.id;
}
const titles = async (where = topicVisible(NOW)) =>
  (await db().select().from(trendTopic).where(where))
    .map((t) => t.title)
    .sort();
const windows = (eligibleDays: number, retentionDays: number) =>
  db()
    .insert(channelDiscovery)
    .values({
      ...DEFAULT_DISCOVERY,
      channelId,
      dailyScan: true,
      scanTime: "05:30",
      eligibleDays,
      retentionDays,
    });
const candidates = async () =>
  (await topicFacts(db(), channelId, { now: NOW, hour: ahead })).candidates.map(
    (c) => [c.title, c.selectedOnly ?? false],
  );
const decide = (
  kind: "topic_chosen" | "topic_asked" | "hour_empty",
  topicId: string | null,
) =>
  db()
    .insert(autopilotDecision)
    .values({ channelId, topicId, kind, hour: ahead });

test("the windows: defaults, the channel's own, and back again", async () => {
  await topic("fresh", 1);
  await topic("old", 10);
  await topic("archived", 40);
  await topic("used", 400, "used");
  expect(await titles()).toEqual(["fresh", "old", "used"]);
  expect(await titles(topicEligible(NOW))).toEqual(["fresh"]);
  expect(await candidates()).toEqual([["fresh", false]]);

  await windows(20, 60);
  expect(await titles()).toEqual(["archived", "fresh", "old", "used"]);
  expect((await candidates()).map(([t]) => t).sort()).toEqual(["fresh", "old"]);
  expect(await db().select().from(trendTopic)).toHaveLength(4);
});

test("a selected topic stays, until its hour is decided otherwise", async () => {
  const id = await topic("promised", 40);
  await decide("topic_asked", id);
  expect(await titles()).toEqual(["promised"]);
  expect(await candidates()).toEqual([["promised", true]]);
  await decide("hour_empty", null);
  expect(await titles()).toEqual([]);
  expect(await candidates()).toEqual([]);
});

test("manual use and restore: while shown, not from the archive", async () => {
  const shown = await topic("shown", 10, "dismissed");
  const gone = await topic("gone", 40, "dismissed");
  expect((await trends.topics(channelId)).topics.map((t) => t.title)).toEqual([
    "shown",
  ]);
  expect((await trends.restore(shown)).status).toBe("new");
  await expect(trends.restore(gone)).rejects.toThrow("older than");

  // Past eligibility: the owner's own video is still made.
  const made: string[] = [];
  const videos = {
    create: async (_: unknown, id: string) => (made.push(id), {}),
  } as never;
  await trends.makeVideo(shown, videos);
  await expect(trends.makeVideo(gone, videos)).rejects.toThrow("older than");
  expect(made).toEqual([shown]);
  const [row] = await db()
    .select()
    .from(trendTopic)
    .where(eq(trendTopic.id, gone));
  expect(row!.status).toBe("dismissed");
});
