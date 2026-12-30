import { rmSync } from "node:fs";
import { TOPIC_SCORE_VERSION, weightedScore } from "@media/schema";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, test } from "vitest";
import { recordEvent } from "../src/activity/events.js";
import { runMigrations } from "../src/db/migrate.js";
import {
  channel,
  trendScan,
  trendTopic,
  video,
  topicHistory,
} from "../src/db/schema.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { PipelineService } from "../src/pipeline/service.js";
import { recordTopicHistory, topicTimeline } from "../src/trends/history.js";
import { TrendService } from "../src/trends/service.js";
import { VideoService } from "../src/videos/service.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import { migrationsUpTo } from "./helpers/migrations.js";

// V15-04 (#441): the evidence of a topic is kept, and what happened to it and
// its video stays, dated and with who did it, also once the video is deleted.

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
const db = () => fresh.database.db;

beforeEach(async () => {
  fresh = await freshDatabase();
}, 60_000);
afterEach(async () => {
  await queue?.stop();
  await fresh.drop();
});

test("backfill copies what is known, and invents nothing", async () => {
  const old = migrationsUpTo(45);
  try {
    await runMigrations(fresh.database, old);
  } finally {
    rmSync(old, { recursive: true, force: true });
  }
  const [c] = await db().insert(channel).values(channelInput()).returning();
  const [v] = await db()
    .insert(video)
    .values({
      channelId: c!.id,
      title: "Made before",
      topic: { type: "text", text: "made before" },
    })
    .returning();
  const [scan] = await db()
    .insert(trendScan)
    .values({
      channelId: c!.id,
      date: "2026-12-01",
      status: "done",
      input: {} as never,
    })
    .returning();
  // As it was then: without the new columns.
  const add = async (rank: number, status: string, videoId: string | null) =>
    (
      await db().execute<{ id: string }>(sql`
        insert into trend_topic (scan_id, channel_id, rank, title, url, source,
          signal, score, why, angle, keys, status, video_id, created_at)
        values (${scan!.id}, ${c!.id}, ${rank}, 'Old topic', 'https://example.org/a',
          '{"type":"hacker_news"}', 'a signal', 61, 'why', 'angle', array['k'],
          ${status}, ${videoId}, '2026-12-01T06:00:00Z')
        returning id`)
    ).rows[0]!.id;
  const used = await add(1, "used", v!.id);
  const dismissed = await add(2, "dismissed", null);
  await db().execute(sql`
    insert into event (at, type, actor, channel_id, video_id)
    values ('2026-12-02T08:00:00Z', 'video_created', 'owner', ${c!.id}, ${v!.id}),
           ('2026-12-03T08:00:00Z', 'step_failed', 'worker', ${c!.id}, ${v!.id}),
           ('2026-12-03T09:00:00Z', 'job_started', 'worker', ${c!.id}, ${v!.id})`);

  await runMigrations(fresh.database);

  const of = async (topicId: string) =>
    (await topicTimeline(db(), { channelId: c!.id, topicId })).entries
      .map((e) => `${e.kind}/${e.actor}/${e.at.slice(0, 10)}`)
      .reverse();
  expect((await of(used)).sort()).toEqual(
    [
      "discovered/worker/2026-12-01",
      "scored/agent/2026-12-01",
      "video_created/owner/2026-12-02",
      "video_failed/worker/2026-12-03",
    ].sort(),
  );
  // Nobody knows when it was dismissed.
  expect((await of(dismissed)).sort()).toEqual([
    "discovered/worker/2026-12-01",
    "scored/agent/2026-12-01",
  ]);
  const [kept] = await db()
    .select()
    .from(trendTopic)
    .where(eq(trendTopic.id, used));
  expect(kept).toMatchObject({ summary: null, scoring: null });
});

test("evidence and history last, also past a deleted video", async () => {
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url, {
    heartbeatSeconds: 10,
    monitorIntervalSeconds: 1,
    expireInSeconds: 60,
    retryDelaySeconds: 1,
  });
  const trends = new TrendService(db(), queue);
  const jobs = new JobService(db(), queue, undefined, trends);
  await jobs.start();
  const videos = new VideoService(db(), new PipelineService(db(), jobs));
  const [c] = await db().insert(channel).values(channelInput()).returning();
  const channelId = c!.id;
  const [scan] = await db()
    .insert(trendScan)
    .values({
      channelId,
      date: "2026-12-30",
      status: "running",
      input: {} as never,
    })
    .returning();
  const criterion = { score: 80, explanation: "it fits" };
  const criteria = {
    relevance: criterion,
    momentum: criterion,
    shortVideo: criterion,
    verifiability: criterion,
  };
  const scoring = {
    version: TOPIC_SCORE_VERSION,
    criteria,
    agent: "codex-cli" as const,
  };
  await trends.complete(scan!.id, {
    topics: [
      {
        source: { type: "hacker_news" },
        title: "A topic with its evidence",
        url: "https://example.org/evidence",
        summary: "The source's own words.",
        signal: "10 points",
        publishedAt: null,
        score: weightedScore(criteria),
        scoring,
        why: "why",
        angle: "angle",
        keys: ["url:example.org/evidence"],
      },
    ],
    candidates: 1,
    sources: [],
  });
  const [topic] = (await trends.topics(channelId)).topics;
  expect(topic).toMatchObject({
    summary: "The source's own words.",
    scoring,
  });
  const id = topic!.id;

  await trends.dismiss(id);
  await trends.dismiss(id);
  await trends.restore(id);
  await trends.restore(id);
  const made = await trends.makeVideo(id, videos);
  await recordEvent(db(), {
    type: "post_published",
    actor: "system",
    videoId: made.id,
    data: { platforms: ["tiktok"], on: true },
  });
  await videos.remove(made.id);
  await recordTopicHistory(db(), id, {
    kind: "selection_replaced",
    actor: "system",
    data: { code: "a_better_one", hour: "2027-01-01T10:00:00.000Z" },
  });

  const { entries } = await topicTimeline(db(), { channelId, topicId: id });
  expect(entries.map((e) => [e.kind, e.actor]).reverse()).toEqual([
    ["discovered", "worker"],
    ["scored", "agent"],
    ["dismissed", "owner"],
    ["restored", "owner"],
    ["video_created", "owner"],
    ["post_published", "system"],
    ["video_deleted", "owner"],
    ["selection_replaced", "system"],
  ]);
  const ofVideo = await topicTimeline(db(), { channelId, videoId: made.id });
  expect(ofVideo.entries.map((e) => e.kind)).toEqual([
    "video_deleted",
    "post_published",
    "video_created",
  ]);
  const first = await topicTimeline(db(), { channelId, limit: 3 });
  const rest = await topicTimeline(db(), { channelId, before: first.next! });
  expect([...first.entries, ...rest.entries]).toEqual(entries);
  expect(rest.next).toBeNull();
  await expect(trends.dismiss(id)).rejects.toThrow(/already made/);

  // The history goes with its channel.
  await db().delete(channel).where(eq(channel.id, channelId));
  expect(await db().select().from(topicHistory)).toEqual([]);
}, 60_000);
