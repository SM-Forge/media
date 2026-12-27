import {
  Calendar,
  EventPage,
  LastNight,
  Notifications,
  StepStatus,
  StudioStatus,
  VideoDetail,
  VideoList,
  type StepKind,
} from "@media/schema";
import { and, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { recordEvent } from "../src/activity/events.js";
import { runMigrations } from "../src/db/migrate.js";
import { asset, channel, post, step, video } from "../src/db/schema.js";
import { buildServer } from "../src/index.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { INPUT_BUILDERS } from "../src/pipeline/inputs.js";
import { PipelineService } from "../src/pipeline/service.js";
import { VideoService } from "../src/videos/service.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import { forgetJobs } from "./helpers/jobs.js";

// V12-99: after the release that switches the thumbnail step on, going back to
// this one must work. The database has then what that release wrote: its enum
// values, steps, jobs, events and files. This one reads them and sets them aside.

const auth = { authorization: "Bearer thumbnail-token" };
let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let jobs: JobService;
let pipeline: PipelineService;
let app: FastifyInstance;
let channelId: string;
const db = () => fresh.database.db;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  await db().execute(
    sql`alter type step_kind add value 'thumbnail' before 'final'`,
  );
  for (const kind of ["thumbnail", "thumbnail_jpeg"])
    await db().execute(sql.raw(`alter type asset_kind add value '${kind}'`));
  queue = new JobQueue(fresh.url);
  jobs = new JobService(db(), queue);
  await jobs.start();
  // The steps here have no real outputs, so their inputs are not built from them.
  pipeline = new PipelineService(
    db(),
    jobs,
    Object.fromEntries(
      Object.keys(INPUT_BUILDERS).map((kind) => [kind, () => ({})]),
    ),
  );
  app = buildServer({
    db: db(),
    jobs,
    workerToken: "thumbnail-token",
    claimWaitMs: 0,
    claimPollMs: 20,
  });
  const [c] = await db()
    .insert(channel)
    .values({ ...channelInput(), defaultModes: { thumbnail: "auto" } })
    .returning();
  channelId = c!.id;
}, 60_000);

beforeEach(async () => {
  await forgetJobs(db());
  await db().delete(video);
});

afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

const BEFORE = ["topic", "research", "script", "storyboard", "voice"] as const;

/** A video at its preview, with the thumbnail step beside it as the next release left it. */
async function atPreview(
  status: StepStatus,
  preview: StepStatus = "waiting_owner",
) {
  const [v] = await db()
    .insert(video)
    .values({
      channelId,
      title: `Emus ${status}`,
      topic: { type: "text", text: "the emu war" },
      modes: { thumbnail: "auto" },
      startAt: new Date(Date.now() - 60_000),
      startedAt: new Date(),
    })
    .returning();
  const videoId = v!.id;
  const [file] = await db()
    .insert(asset)
    .values({
      kind: "thumbnail",
      videoId,
      channelId,
      objectKey: `ttl-60d/${videoId}`,
      bytes: 1,
      sha256: "0".repeat(64),
      mime: "image/png",
      ttlClass: "60d",
    })
    .returning();
  const add = async (kind: StepKind, at: StepStatus, output: unknown) => {
    const [row] = await db()
      .insert(step)
      .values({ videoId, kind, version: 1, status: at, input: {}, output })
      .returning();
    return row!.id;
  };
  for (const kind of BEFORE) await add(kind, "approved", {});
  const previewId = await add("preview", preview, {});
  // Not the format this version knows, either.
  const thumbnailId = await add("thumbnail", status, {
    type: "a later one",
    pngAssetId: file!.id,
  });
  const job = { stepId: thumbnailId, stepVersion: 1 };
  if (["running", "paused_usage_limit"].includes(status))
    await queue.send(job, "thumbnail");
  await db().transaction(async (tx) => {
    for (const type of ["job_started", "gate_opened"] as const)
      await recordEvent(tx, {
        type,
        actor: "worker",
        videoId,
        step: { kind: "thumbnail", version: 1 },
      });
  });
  return { videoId, previewId, thumbnailId, job };
}

const get = async (url: string) => {
  const r = await app.inject({ method: "GET", url });
  expect(r.statusCode, url).toBe(200);
  return r.json();
};
const latest = async (videoId: string, kind: StepKind) =>
  (
    await db()
      .select()
      .from(step)
      .where(and(eq(step.videoId, videoId), eq(step.kind, kind)))
      .orderBy(step.version)
  ).at(-1);
const claim = async (lane?: string) => {
  const url = lane
    ? `/api/worker/lanes/${lane}/claim`
    : "/api/worker/jobs/claim";
  const worker = {
    runtime: "macos-gpu",
    drawsApart: true,
    drawsAhead: true,
    makesThumbnails: true,
  };
  const r = await app.inject({
    method: "POST",
    url,
    headers: auth,
    payload: { worker },
  });
  return r.statusCode === 200 ? r.json().job : undefined;
};

test.each(StepStatus.options)(
  "every page opens with a thumbnail that is %s, and none shows it as a step to act on",
  async (status) => {
    const { videoId } = await atPreview(status);
    await db().insert(post).values({
      videoId,
      platform: "instagram",
      plannedAt: new Date(),
    });
    const [listed] = VideoList.parse(await get("/api/videos"));
    expect(listed!.step?.kind).toBe("preview");
    expect(listed!.steps.map((s) => s.kind)).toEqual([...BEFORE, "preview"]);
    const detail = VideoDetail.parse(await get(`/api/videos/${videoId}`));
    expect(detail.steps.map((s) => s.kind)).toContain("thumbnail");
    expect(LastNight.parse(await get("/api/videos/last-night"))).toHaveLength(
      1,
    );
    const { events } = EventPage.parse(await get("/api/events"));
    expect(events.map((e) => e.stepKind)).toContain("thumbnail");
    Notifications.parse(await get("/api/notifications"));
    expect(StudioStatus.parse(await get("/api/status")).jobs).toEqual([]);
    const now = Date.now();
    const range = [-1, 1].map((d) => new Date(now + d * 864e5).toISOString());
    const calendar = await get(`/api/calendar?from=${range[0]}&to=${range[1]}`);
    expect(Calendar.parse(calendar).posts).toHaveLength(1);
    await get("/api/search?q=emus");
    await get(`/api/channels/${channelId}`);
  },
);

test.each(StepStatus.options)(
  "a video whose thumbnail is %s goes on to its end as before the step",
  async (status) => {
    const { videoId, previewId } = await atPreview(status);
    await pipeline.gate(previewId, { action: "approve" });
    for (const kind of ["final", "publish_pack"] as const) {
      const row = await latest(videoId, kind);
      expect(row?.status, kind).toBe("running");
      await db()
        .update(step)
        .set({ status: "waiting_owner", output: {} })
        .where(eq(step.id, row!.id));
      await pipeline.gate(row!.id, { action: "approve" });
    }
    const { status: end } = VideoDetail.parse(
      await get(`/api/videos/${videoId}`),
    );
    expect(end).toBe("done");
    // Set aside, for the release that knows it.
    expect((await latest(videoId, "thumbnail"))?.status).toBe(status);
  },
);

test("no worker gets its job, in no lane; the job waits, and the others are handed out", async () => {
  const { videoId, previewId, job } = await atPreview("running", "failed");
  await atPreview("paused_usage_limit");
  for (const lane of [undefined, "ai", "voice", "render"])
    expect(await claim(lane)).toBeUndefined();
  await pipeline.retry(previewId);
  expect((await claim("ai"))?.kind).toBe("preview");
  expect((await latest(videoId, "preview"))?.version).toBe(2);
  expect(await db().transaction((tx) => queue.holds(job, tx))).toBe(true);
});

test("the repair pass leaves it alone, with or without its job", async () => {
  for (const status of ["pending", "running", "paused_usage_limit"] as const) {
    const { videoId } = await atPreview(status);
    await forgetJobs(db());
    expect(await pipeline.repair(videoId)).toEqual([]);
    expect((await latest(videoId, "thumbnail"))?.status).toBe(status);
  }
});

test("a new storyboard makes it out of date, for the release that knows it", async () => {
  const { videoId } = await atPreview("approved");
  const board = await latest(videoId, "storyboard");
  await pipeline.gate(board!.id, { action: "regenerate", comment: "Shorter" });
  const again = await latest(videoId, "storyboard");
  await db()
    .update(step)
    .set({ status: "waiting_owner", output: {} })
    .where(eq(step.id, again!.id));
  await pipeline.gate(again!.id, { action: "approve" });
  expect(await latest(videoId, "thumbnail")).toMatchObject({
    status: "stale",
    keepable: true,
    version: 1,
  });
  expect((await latest(videoId, "preview"))?.status).toBe("stale");
});

test("nothing can be asked of it here, nor its mode set", async () => {
  const { videoId, thumbnailId } = await atPreview("waiting_owner");
  for (const ask of [
    () => pipeline.gate(thumbnailId, { action: "approve" }),
    () => pipeline.retry(thumbnailId),
    () => pipeline.cancel(thumbnailId),
  ])
    await expect(ask()).rejects.toThrow(/has no thumbnail step/);
  const r = await app.inject({
    method: "PUT",
    url: `/api/videos/${videoId}/modes/thumbnail`,
    payload: { mode: "auto" },
  });
  expect(r.statusCode).toBe(422);
});

test("a video with one can be rejected, and deleted", async () => {
  const { videoId, previewId, thumbnailId } = await atPreview("running");
  await pipeline.gate(previewId, { action: "reject", reason: null });
  expect((await latest(videoId, "thumbnail"))?.status).toBe("failed");
  await new VideoService(db(), pipeline).remove(videoId);
  expect(
    await db().select().from(step).where(eq(step.id, thumbnailId)),
  ).toEqual([]);
});
