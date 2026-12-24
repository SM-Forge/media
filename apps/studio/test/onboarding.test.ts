import { planIssues, Setup, STEP_OUTPUTS } from "@media/schema";
import { resolveScene } from "@media/scenes";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, test } from "vitest";
import { workerSeen } from "../src/activity/runs.js";
import { runMigrations } from "../src/db/migrate.js";
import {
  avatarVersion,
  channel,
  event,
  post,
  step,
  trendTopic,
  video,
} from "../src/db/schema.js";
import { buildServer, PostReminders } from "../src/index.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { SAMPLE_CHANNELS, SAMPLE_VIDEOS } from "../src/samples/content.js";
import { TrendService } from "../src/trends/service.js";
import { StyleService } from "../src/styles/service.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

// V12-11 (PRD FR-UI-7): the checklist says what is really set up, and the
// sample workspace comes, runs nothing and goes without touching real data.

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let trends: TrendService;
let app: FastifyInstance;
const db = () => fresh.database.db;

beforeEach(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url);
  trends = new TrendService(db(), queue);
  const styles = new StyleService(db(), queue, {});
  const jobs = new JobService(
    db(),
    queue,
    undefined,
    trends,
    undefined,
    styles,
  );
  await jobs.start();
  app = buildServer({ db: db(), jobs, trends, styles, telegram: true });
}, 60_000);
afterEach(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

const call = async (
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  payload?: object,
) => {
  const r = await app.inject({ method, url, ...(payload && { payload }) });
  return { status: r.statusCode, body: r.json() };
};
const setup = async () => Setup.parse((await call("GET", "/api/setup")).body);
const NOTHING: Setup = {
  channel: false,
  voice: false,
  avatar: false,
  worker: false,
  telegram: true,
  video: false,
  posted: false,
  sample: false,
};

async function ownVideo() {
  const [c] = await db().insert(channel).values(channelInput()).returning();
  const [v] = await db()
    .insert(video)
    .values({
      channelId: c!.id,
      title: "Mine",
      topic: { type: "text", text: "Mine" },
      status: "done",
    })
    .returning();
  await db()
    .insert(event)
    .values({ type: "video_done", actor: "system", videoId: v!.id });
  return { channelId: c!.id, videoId: v!.id };
}

test("the checklist follows what is really set up", async () => {
  expect(await setup()).toEqual(NOTHING);

  const { channelId, videoId } = await ownVideo();
  expect(await setup()).toEqual({ ...NOTHING, channel: true, video: true });

  await db()
    .update(channel)
    .set({
      avatar: SAMPLE_CHANNELS.code.avatar!,
      voice: { source: "clone", engine: "chatterbox", sampleAssetIds: [] },
    } as never)
    .where(eq(channel.id, channelId));
  await workerSeen(db(), { runtime: "macos-gpu" });
  await db().insert(post).values({
    videoId,
    platform: "tiktok",
    plannedAt: new Date(),
    postedAt: new Date(),
  });
  expect(await setup()).toEqual({
    channel: true,
    voice: true,
    avatar: true,
    worker: true,
    telegram: true,
    video: true,
    posted: true,
    sample: false,
  });

  // An archived channel makes nothing more; what was finished stays finished.
  await db().update(channel).set({ archivedAt: new Date() });
  expect(await setup()).toMatchObject({
    channel: false,
    voice: false,
    avatar: false,
    video: true,
    posted: true,
  });
});

test("the sample is complete, follows the pipeline's own rules, and counts for nothing", async () => {
  const added = await call("POST", "/api/sample");
  expect(added.status, JSON.stringify(added.body)).toBe(201);
  expect(added.body).toEqual({ ...NOTHING, sample: true });
  expect(await call("POST", "/api/sample")).toMatchObject({
    status: 409,
    body: { error: "the sample workspace is already there" },
  });

  const channels = (await call("GET", "/api/channels")).body;
  expect(channels).toHaveLength(2);
  for (const c of channels) {
    expect(c.sample).toBe(true);
    expect(c.name).toMatch(/^Sample: /);
    // Each page that reads it accepts it.
    expect((await call("GET", `/api/channels/${c.id}`)).status).toBe(200);
  }
  expect((await call("GET", "/api/avatars")).body).toHaveLength(2);
  const videos = (await call("GET", "/api/videos")).body;
  expect(videos).toHaveLength(SAMPLE_VIDEOS.length);
  // Every script and storyboard is one the real steps would accept.
  const steps = await db().select().from(step);
  const FILES = ["voice", "preview"];
  for (const s of steps.filter((s) => !FILES.includes(s.kind)))
    expect(
      STEP_OUTPUTS[s.kind].safeParse(s.output).error,
      s.kind,
    ).toBeUndefined();
  for (const s of steps.filter((s) => s.kind === "storyboard"))
    expect(
      planIssues(s.output as never, s.input as never, resolveScene),
    ).toEqual([]);
  expect(await db().select().from(avatarVersion)).toHaveLength(2);
  expect(
    (
      await call(
        "GET",
        "/api/calendar?from=2020-01-01T00:00:00Z&to=2100-01-01T00:00:00Z",
      )
    ).status,
  ).toBeLessThan(500);
});

test("nothing runs in the sample", async () => {
  await call("POST", "/api/sample");
  const [c] = await db()
    .select()
    .from(channel)
    .where(eq(channel.slug, SAMPLE_CHANNELS.terminal.slug));
  const refused = {
    status: 409,
    body: {
      error:
        "this is the sample workspace, where nothing runs: use a channel of your own",
    },
  };
  const waiting = await db()
    .select()
    .from(step)
    .where(eq(step.status, "waiting_owner"));
  expect(waiting).toHaveLength(3);
  for (const s of waiting) {
    const at = `/api/steps/${s.id}`;
    expect(
      await call("POST", `${at}/gate`, { action: "approve" }),
    ).toMatchObject(refused);
    expect(
      await call("POST", `${at}/gate`, { action: "regenerate", comment: "x" }),
    ).toMatchObject(refused);
  }
  expect(
    await call("POST", "/api/videos", {
      channelId: c!.id,
      title: "New",
      topic: { type: "text", text: "New" },
    }),
  ).toMatchObject(refused);
  expect(
    await call("POST", `/api/channels/${c!.id}/topics/scan`, {}),
  ).toMatchObject(refused);
  const [topic] = await db().select().from(trendTopic);
  expect(
    await call("POST", `/api/topics/${topic!.id}/video`, {}),
  ).toMatchObject(refused);
  expect(
    await call("POST", `/api/channels/${c!.id}/style-runs`, {}),
  ).toMatchObject(refused);
  // The daily scan and the reminders pass it by.
  await db()
    .update(channel)
    .set({ topicSources: [{ type: "hacker_news" }] });
  await trends.daily();
  await db()
    .update(post)
    .set({
      plannedAt: new Date(Date.now() - 60_000),
      postedAt: null,
      link: null,
    });
  const sent: string[] = [];
  const reminders = new PostReminders(
    db(),
    async (m) => sent.push(m) > 0,
    "http://localhost:8080",
    { warn: () => {} },
  );
  expect(await reminders.run()).toBe(0);
  expect(sent).toEqual([]);
  expect((await call("GET", "/api/status")).body.jobs).toEqual([]);
  expect((await call("GET", "/api/notifications")).body.unread).toBe(0);
});

test("removing the sample takes all of it and nothing else", async () => {
  const mine = await ownVideo();
  const before = (await call("GET", "/api/events")).body.events;
  await call("POST", "/api/sample");
  // The owner looked around, and changed things.
  const [c] = await db()
    .select()
    .from(channel)
    .where(eq(channel.slug, SAMPLE_CHANNELS.code.slug));
  await db()
    .insert(event)
    .values({ type: "channel_updated", actor: "owner", channelId: c!.id });

  const removed = await call("DELETE", "/api/sample");
  expect(removed).toEqual({
    status: 200,
    body: { ...NOTHING, channel: true, video: true },
  });
  expect((await db().select().from(channel)).map((x) => x.id)).toEqual([
    mine.channelId,
  ]);
  expect((await db().select().from(video)).map((x) => x.id)).toEqual([
    mine.videoId,
  ]);
  expect(await db().select().from(step)).toEqual([]);
  expect(await db().select().from(avatarVersion)).toEqual([]);
  const after = (await call("GET", "/api/events")).body.events;
  expect(after.map((e: { type: string }) => e.type)).toEqual([
    "sample_removed",
    "sample_added",
    ...before.map((e: { type: string }) => e.type),
  ]);

  // Nothing left to remove is no error, and it can come back.
  expect((await call("DELETE", "/api/sample")).status).toBe(200);
  expect((await call("GET", "/api/events")).body.events).toHaveLength(
    after.length,
  );
  expect((await call("POST", "/api/sample")).status).toBe(201);
});

test("a removal that stopped half-way goes on", async () => {
  await call("POST", "/api/sample");
  await db().delete(video);
  await db().delete(channel).where(eq(channel.slug, SAMPLE_CHANNELS.code.slug));
  await db().update(channel).set({ archivedAt: new Date() });
  expect(await setup()).toMatchObject({ sample: true });
  expect((await call("DELETE", "/api/sample")).body).toEqual(NOTHING);
  expect(await db().select().from(channel)).toEqual([]);
});
