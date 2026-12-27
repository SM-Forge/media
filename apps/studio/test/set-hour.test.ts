import { randomUUID } from "node:crypto";
import {
  AWAKE_UNTIL_HEADER,
  LastNight,
  SET_HOUR_MODES,
  StudioStatus,
  Video,
  VideoDetail,
  VideoList,
  waitsForItsHour,
} from "@media/schema";
import { and, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { runMigrations } from "../src/db/migrate.js";
import { channel, event, step, video } from "../src/db/schema.js";
import { buildServer } from "../src/index.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { PipelineService } from "../src/pipeline/service.js";
import {
  AWAKE_AFTER_MS,
  awakeUntil,
  StartService,
} from "../src/pipeline/starts.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import { forgetJobs } from "./helpers/jobs.js";

// V12-65 (FR-PL-12): a video that starts at a set hour. `due(now)` is the pass
// of every minute; the tests move its clock, never the hour.

const auth = { authorization: "Bearer hour-token" };
const MIN = 60_000;
const HOUR = 60 * MIN;
const inMs = (ms: number) => new Date(Date.now() + ms);

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let app: FastifyInstance;
let starts: StartService;
let pipeline: PipelineService;
let channelId: string;
const db = () => fresh.database.db;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url);
  const jobs = new JobService(db(), queue);
  await jobs.start();
  pipeline = new PipelineService(db(), jobs);
  starts = new StartService(db(), pipeline);
  app = buildServer({
    db: db(),
    jobs,
    workerToken: "hour-token",
    claimWaitMs: 100,
    claimPollMs: 50,
  });
  const [c] = await db()
    .insert(channel)
    // The channel stops everywhere, but at the final.
    .values({ ...channelInput(), defaultModes: { final: "auto" } })
    .returning();
  channelId = c!.id;
}, 60_000);
afterEach(async () => {
  await forgetJobs(db());
  await db().delete(event);
  await db().delete(video);
  await db().update(channel).set({ archivedAt: null });
});
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

const call = (method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
  app.inject({ method, url, ...(payload && { payload }) });
const create = (startAt?: string) =>
  call("POST", "/api/videos", {
    channelId,
    title: "Tonight",
    topic: { type: "text", text: "git aliases" },
    ...(startAt && { startAt }),
  });
/** A video that waits for `hour`. */
async function waiting(hour = inMs(HOUR)): Promise<string> {
  const r = await create(hour.toISOString());
  expect(r.statusCode, r.body).toBe(201);
  return r.json().id as string;
}
const detail = async (id: string) =>
  VideoDetail.parse((await call("GET", `/api/videos/${id}`)).json());
const kinds = async (id: string) => (await detail(id)).steps.map((s) => s.kind);
const jobs = async () =>
  (await db().execute(sql`select id from pgboss.job where name = 'media-jobs'`))
    .rows.length;
const events = async (videoId: string) =>
  (
    await db()
      .select()
      .from(event)
      .where(eq(event.videoId, videoId))
      .orderBy(event.id)
  ).map((e) => `${e.type}/${e.actor}`);

test("the video exists at once, and its research starts at its hour", async () => {
  // With the owner's offset: the same instant, whatever the Studio's zone.
  const hour = inMs(2 * HOUR);
  const local = new Date(hour.getTime() + 2 * HOUR)
    .toISOString()
    .replace("Z", "+02:00");
  const made = Video.parse((await create(local)).json());
  expect(made).toMatchObject({
    status: "in_progress",
    startAt: hour.toISOString(),
    startedAt: null,
  });
  expect(waitsForItsHour(made)).toBe(true);
  expect(await detail(made.id)).toMatchObject({ modes: SET_HOUR_MODES });
  // Neither pass takes it for one that stands still, and nothing is at work.
  expect(await starts.due()).toEqual([]);
  expect(await pipeline.repair()).toEqual([]);
  expect(
    StudioStatus.parse((await call("GET", "/api/status")).json()).jobs,
  ).toEqual([]);
  expect(await jobs()).toBe(0);
  const [listed] = VideoList.parse((await call("GET", "/api/videos")).json());
  expect(listed).toMatchObject({
    startAt: hour.toISOString(),
    step: { kind: "topic", status: "approved" },
  });

  expect(await starts.due(hour)).toEqual([
    { videoId: made.id, started: ["research"], done: false },
  ]);
  expect(await starts.due(hour)).toEqual([]);
  expect(await kinds(made.id)).toEqual(["topic", "research"]);
  expect(await jobs()).toBe(1);
  expect((await detail(made.id)).startedAt).toBe(hour.toISOString());
  expect(await events(made.id)).toEqual([
    "video_created/owner",
    "video_started/system",
  ]);
});

test("the usual way starts at once, with the channel's modes", async () => {
  const { id } = (await create()).json();
  const v = await detail(id);
  expect(v).toMatchObject({ startAt: null, startedAt: null, modes: {} });
  expect(v.steps.map((s) => s.kind)).toEqual(["topic", "research"]);
  expect(waitsForItsHour(v)).toBe(false);
  // "Start now" asks for what is so; there is no hour to change.
  expect((await call("POST", `/api/videos/${id}/start`)).statusCode).toBe(200);
  expect(await jobs()).toBe(1);
  const r = await call("PUT", `/api/videos/${id}/start-at`, {
    startAt: inMs(HOUR).toISOString(),
  });
  expect(r.statusCode).toBe(409);
  expect(r.json().error).toBe("the video has already started");
  expect((await call("POST", `/api/videos/${id}/discard`)).statusCode).toBe(
    409,
  );
});

test("a time that has passed, is too far or has no zone is refused", async () => {
  const id = await waiting();
  const move = (startAt: string) =>
    call("PUT", `/api/videos/${id}/start-at`, { startAt });
  for (const send of [create, move]) {
    const past = await send(inMs(-1).toISOString());
    expect(past.statusCode).toBe(422);
    expect(past.json().error).toMatch(/^this time has passed/);
    const far = await send(inMs(7 * 24 * HOUR + MIN).toISOString());
    expect(far.statusCode).toBe(422);
    expect(far.json().error).toMatch(/within the next 7 days$/);
    expect((await send("2026-12-27T23:00:00")).statusCode).toBe(422);
    expect((await send("tonight")).statusCode).toBe(422);
  }
  expect((await move(inMs(7 * 24 * HOUR - MIN).toISOString())).statusCode).toBe(
    200,
  );
  expect(await db().select().from(video)).toHaveLength(1);
});

test("until then the owner starts it, moves it or discards it", async () => {
  const [now, moved, discarded] = [
    await waiting(),
    await waiting(),
    await waiting(),
  ] as const;
  const r = await call("POST", `/api/videos/${now}/start`);
  expect(r.statusCode).toBe(200);
  // It still runs on its own up to its final.
  expect(VideoDetail.parse(r.json())).toMatchObject({ modes: SET_HOUR_MODES });
  expect(await kinds(now)).toEqual(["topic", "research"]);

  const later = inMs(3 * HOUR);
  await call("PUT", `/api/videos/${moved}/start-at`, {
    startAt: later.toISOString(),
  });
  const gone = await call("POST", `/api/videos/${discarded}/discard`);
  expect(VideoDetail.parse(gone.json()).status).toBe("rejected");

  expect(await starts.due(inMs(2 * HOUR))).toEqual([]);
  expect((await starts.due(later)).map((f) => f.videoId)).toEqual([moved]);
  expect(await kinds(discarded)).toEqual(["topic"]);
  expect(await events(now)).toContain("video_started/owner");
  expect(await events(moved)).toEqual([
    "video_created/owner",
    "video_start_moved/owner",
    "video_started/system",
  ]);
  expect(await events(discarded)).toContain("video_rejected/owner");

  for (const act of ["start", "discard"]) {
    const closed = await call("POST", `/api/videos/${discarded}/${act}`);
    expect(closed.statusCode).toBe(409);
    expect(closed.json().error).toBe("the video is rejected");
    expect(
      (await call("POST", `/api/videos/${randomUUID()}/${act}`)).statusCode,
    ).toBe(404);
  }
});

test("its hour and “Start now” at one moment start it once", async () => {
  for (let i = 0; i < 5; i += 1) {
    const id = await waiting();
    const before = await jobs();
    const hour = inMs(2 * HOUR);
    const [r] = await Promise.all([
      call("POST", `/api/videos/${id}/start`),
      starts.due(hour),
      starts.due(hour),
      pipeline.repair(),
    ]);
    expect(r.statusCode, r.body).toBe(200);
    expect(await kinds(id)).toEqual(["topic", "research"]);
    expect(await jobs()).toBe(before + 1);
    expect(
      (await events(id)).filter((e) => e.startsWith("video_started")),
    ).toHaveLength(1);
  }
});

test("a Studio that was off at the hour starts it when it is back", async () => {
  const id = await waiting();
  const again = new JobQueue(fresh.url);
  const service = new JobService(db(), again);
  await service.start();
  try {
    const next = new StartService(db(), new PipelineService(db(), service));
    const back = inMs(10 * HOUR);
    expect(await next.due(back)).toMatchObject([{ videoId: id }]);
    expect((await detail(id)).startedAt).toBe(back.toISOString());
    expect(await jobs()).toBe(1);
  } finally {
    await again.stop();
  }
});

test("a start that fails changes nothing, and the next pass tries again", async () => {
  const id = await waiting();
  const hour = inMs(2 * HOUR);
  const send = queue.send;
  queue.send = () => Promise.reject(new Error("the queue is away"));
  try {
    expect(await starts.due(hour)).toEqual([{ videoId: id, problem: "Error" }]);
  } finally {
    queue.send = send;
  }
  expect((await detail(id)).startedAt).toBeNull();
  expect(await kinds(id)).toEqual(["topic"]);
  expect(await starts.due(hour)).toMatchObject([{ started: ["research"] }]);
});

test("nothing starts in an archived channel, until it is restored", async () => {
  const id = await waiting();
  await db().update(channel).set({ archivedAt: new Date() });
  expect(await starts.due(inMs(2 * HOUR))).toEqual([]);
  expect(await awakeUntil(db())).toBeUndefined();
  expect((await call("POST", `/api/videos/${id}/start`)).statusCode).toBe(409);
  await db().update(channel).set({ archivedAt: null });
  expect(await starts.due(inMs(2 * HOUR))).toHaveLength(1);
});

test("a claim says until when to stay awake, only for an hour of the next 12", async () => {
  const claim = async () => {
    const r = await app.inject({
      method: "POST",
      url: "/api/worker/lanes/render/claim",
      headers: auth,
      payload: {},
    });
    expect(r.statusCode).toBe(204);
    return r.headers[AWAKE_UNTIL_HEADER];
  };
  expect(await claim()).toBeUndefined();
  const tomorrow = inMs(13 * HOUR);
  await waiting(tomorrow);
  expect(await claim()).toBeUndefined();
  const [first, last] = [inMs(HOUR), inMs(11 * HOUR)];
  const id = await waiting(last);
  await waiting(first);
  const until = (hour: Date) =>
    new Date(hour.getTime() + AWAKE_AFTER_MS).toISOString();
  expect(await claim()).toBe(until(last));
  await call("POST", `/api/videos/${id}/discard`);
  expect(await claim()).toBe(until(first));
  // One that cannot start does not keep the Mac awake for ever.
  await db().delete(video).where(eq(video.startAt, tomorrow));
  const at = (ms: number) => awakeUntil(db(), new Date(first.getTime() + ms));
  expect((await at(AWAKE_AFTER_MS - 1))?.toISOString()).toBe(until(first));
  expect(await at(AWAKE_AFTER_MS)).toBeUndefined();
});

test("a usage limit that ends within 12 hours keeps the Mac awake for a set-hour video only", async () => {
  const worker = async (url: string, payload: object) => {
    const r = await app.inject({
      method: "POST",
      url: `/api/worker/${url}`,
      headers: auth,
      payload,
    });
    expect(r.statusCode, r.body).toBe(200);
    return r;
  };
  /** Its research reaches the limit, until `reset`. */
  const paused = async (id: string, reset: Date) => {
    const { job } = (await worker("jobs/claim", {})).json();
    expect(job.stepId).toBe((await detail(id)).steps.at(-1)!.id);
    await worker(`jobs/${job.id}/fail`, {
      reason: "usage_limit",
      detail: "limit",
      retryAt: reset.toISOString(),
    });
    expect((await detail(id)).steps.at(-1)!.status).toBe("paused_usage_limit");
  };
  const tonight = async () => {
    const id = await waiting();
    await call("POST", `/api/videos/${id}/start`);
    return id;
  };
  const held = async (after = 0) =>
    (await awakeUntil(db(), inMs(after)))?.getTime();
  const soon = inMs(5 * HOUR);

  // One made the usual way holds nothing.
  await paused((await create()).json().id as string, soon);
  expect(await held()).toBeUndefined();
  await forgetJobs(db());
  // Nor does a limit of days, until its end is near.
  const days = inMs(72 * HOUR);
  await paused(await tonight(), days);
  expect(await held()).toBeUndefined();
  expect(await held(61 * HOUR)).toBe(days.getTime() + AWAKE_AFTER_MS);
  await forgetJobs(db());

  const id = await tonight();
  await paused(id, soon);
  const until = soon.getTime() + AWAKE_AFTER_MS;
  expect(await held()).toBe(until);
  // The later of the two counts: an hour to come, or the end of the limit.
  const next = await waiting(inMs(2 * HOUR));
  expect(await held()).toBe(until);
  const late = inMs(8 * HOUR);
  await call("PUT", `/api/videos/${next}/start-at`, {
    startAt: late.toISOString(),
  });
  expect(await held()).toBe(late.getTime() + AWAKE_AFTER_MS);
  await call("POST", `/api/videos/${next}/discard`);
  await db().update(channel).set({ archivedAt: new Date() });
  expect(await held()).toBeUndefined();
  await db().update(channel).set({ archivedAt: null });

  // The limit is over: the hold ends, whether the job is taken again or not.
  expect(await held(5 * HOUR + AWAKE_AFTER_MS + MIN)).toBeUndefined();
  await db().execute(
    sql`update pgboss.job set start_after = now() where name = 'media-jobs'`,
  );
  const { job } = (await worker("jobs/claim", {})).json();
  expect((await detail(id)).steps.at(-1)).toMatchObject({
    id: job.stepId,
    status: "running",
  });
  expect(await held()).toBeUndefined();
  // It reaches the limit once more: the new end counts, not the first.
  const second = inMs(9 * HOUR);
  await worker(`jobs/${job.id}/fail`, {
    reason: "usage_limit",
    detail: "limit",
    retryAt: second.toISOString(),
  });
  expect(await held()).toBe(second.getTime() + AWAKE_AFTER_MS);
});

test("a job is handed out even when that cannot be told", async () => {
  await create();
  const broken = buildServer({
    db: new Proxy(db(), {
      get: (target, key) => {
        if (key === "select")
          return () => {
            throw new Error("no answer");
          };
        return Reflect.get(target, key) as unknown;
      },
    }),
    jobs: new JobService(db(), queue),
    workerToken: "hour-token",
  });
  const r = await broken.inject({
    method: "POST",
    url: "/api/worker/jobs/claim",
    headers: auth,
    payload: {},
  });
  expect(r.statusCode, r.body).toBe(200);
  expect(r.json().job.kind).toBe("research");
  await broken.close();
});

test("the last night: what is finished, waits, failed and why, or is still made", async () => {
  const night = async () =>
    LastNight.parse((await call("GET", "/api/videos/last-night")).json());
  expect(await night()).toEqual([]);
  const ago = (ms: number) => inMs(-ms);
  const seed = async (
    title: string,
    startAt: Date,
    latest?: Partial<typeof step.$inferInsert>,
    over: Partial<typeof video.$inferInsert> = {},
  ) => {
    const [v] = await db()
      .insert(video)
      .values({
        channelId,
        title,
        topic: { type: "text", text: title },
        startAt,
        startedAt: startAt,
        ...over,
      })
      .returning();
    if (latest)
      await db()
        .insert(step)
        .values({ videoId: v!.id, version: 1, kind: "script", ...latest });
    return v!.id;
  };
  await seed("the night before", ago(30 * HOUR), { status: "failed" });
  await seed("stopped", ago(5 * HOUR), {
    status: "failed",
    failure: { reason: "error", detail: "no model", cause: "worker_setup" },
  });
  await seed("made", ago(8 * HOUR), { kind: "final", status: "waiting_owner" });
  await seed("limit", ago(6 * HOUR), { status: "paused_usage_limit" });
  await seed("at work", ago(4 * HOUR), { status: "running" });
  const last = await seed("not wanted", ago(3 * HOUR), undefined, {
    status: "rejected",
  });
  await seed("discarded before", ago(HOUR), undefined, {
    status: "rejected",
    startedAt: null,
  });
  await waiting();
  await create();
  const found = await night();
  expect(found.map((v) => [v.title, v.night])).toEqual([
    ["made", "finished"],
    ["limit", "waiting"],
    ["stopped", "failed"],
    ["at work", "making"],
  ]);
  expect(found[2]!.step).toMatchObject({
    kind: "script",
    failure: "error",
    cause: "worker_setup",
  });
  // A night whose videos were all rejected is over: the one before stays away.
  await db().update(video).set({ status: "rejected" });
  expect(await night()).toEqual([]);
  expect(
    await db()
      .select()
      .from(video)
      .where(and(eq(video.id, last))),
  ).toHaveLength(1);
});
