import {
  AutopilotOverview,
  STEP_KINDS,
  type StepClaimedJob,
  type StepKind,
} from "@media/schema";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { AutopilotService } from "../src/autopilot/service.js";
import { startByItself } from "../src/autopilot/start.js";
import { runMigrations } from "../src/db/migrate.js";
import {
  autopilot,
  autopilotChannel,
  autopilotDecision,
  autopilotStart,
  channel,
  settings,
  trendScan,
  video,
} from "../src/db/schema.js";
import { buildServer, TrendService, VideoService } from "../src/index.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { PipelineService } from "../src/pipeline/service.js";
import { awakeUntil, StartService } from "../src/pipeline/starts.js";
import { AssetService } from "../src/storage/assets.js";
import type { ObjectStore } from "../src/storage/object-store.js";
import { freshDatabase } from "./helpers/db.js";
import { ALL_AUTO, allAuto, channelInput } from "./helpers/fixtures.js";
import { forgetJobs } from "./helpers/jobs.js";
import { latest, playWorker } from "./helpers/player.js";
import { freshStore } from "./helpers/storage.js";
import { NEW_WORKER } from "./helpers/thumbnail.js";

// V14-2 (#397, FR-AP-3, ADR-M25): the one Stop, for what is searched and made.
// `autopilot-stop-posts.test.ts` has what goes out.

const TOKEN = "stop-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const HOUR = 3_600_000;
let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let store: ObjectStore;
let queue: JobQueue;
let jobs: JobService;
let pipeline: PipelineService;
let videos: VideoService;
let trends: TrendService;
let starts: StartService;
let app: FastifyInstance;
let channelId: string;
const db = () => fresh.database.db;
const player = playWorker({
  app: () => app,
  token: TOKEN,
  channelId: () => channelId,
});

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  store = await freshStore();
  const assets = new AssetService(db(), store);
  queue = new JobQueue(fresh.url);
  trends = new TrendService(db(), queue);
  jobs = new JobService(db(), queue, assets, trends);
  await jobs.start();
  pipeline = new PipelineService(db(), jobs);
  videos = new VideoService(db(), pipeline);
  starts = new StartService(db(), pipeline);
  app = buildServer({
    db: db(),
    jobs,
    assets,
    trends,
    workerToken: TOKEN,
    claimWaitMs: 150,
    claimPollMs: 50,
  });
}, 60_000);
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  store?.destroy();
  await fresh?.drop();
});
beforeEach(async () => {
  await forgetJobs(db());
  await db().delete(video);
  await db().delete(channel);
  for (const t of [autopilotDecision, autopilotStart, autopilot, settings])
    await db().delete(t);
  // Every step passes by itself, so that something always wants to follow.
  channelId = await newChannel("one");
});

async function newChannel(slug: string) {
  const [c] = await db()
    .insert(channel)
    .values({
      ...channelInput(slug),
      name: slug,
      defaultModes: ALL_AUTO,
      topicSources: [{ type: "hacker_news" }],
    })
    .returning();
  await db().insert(autopilotChannel).values({ channelId: c!.id, on: true });
  return c!.id;
}
const call = async (
  method: "GET" | "POST" | "PUT",
  url: string,
  payload?: object,
) => {
  const r = await app.inject({ method, url, ...(payload && { payload }) });
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json();
};
const stop = async (stopped = true, of = "/api/autopilot") =>
  AutopilotOverview.parse(
    await call("PUT", `${of}/stop`, {
      stopped,
      ...(!stopped && { shown: await shownAt(of) }),
    }),
  );
/** The Stop the owner sees there. */
const shownAt = async (of: string) => {
  const { stop, channels } = AutopilotOverview.parse(
    await call("GET", "/api/autopilot"),
  );
  return of === "/api/autopilot"
    ? stop.at
    : channels.find((c) => c.channelId === channelId)!.stoppedAt;
};
const ofChannel = () => `/api/channels/${channelId}/autopilot`;
const byHand = async (over = {}) =>
  (
    await call("POST", "/api/videos", {
      channelId,
      title: "By hand",
      topic: { type: "text", text: "git" },
      ...over,
    })
  ).id as string;
async function byItself(id = channelId): Promise<string> {
  const r = await startByItself(
    db(),
    { what: "video", channelId: id, ai: () => null },
    (may) =>
      videos.makeByItself(may, {
        title: "By itself",
        topic: { type: "text", text: "git" },
      }),
  );
  if (!r.started) throw new Error(r.why);
  return r.result.id;
}
/** What a worker is given now; undefined: nothing. */
async function claim(): Promise<StepClaimedJob | undefined> {
  const r = await app.inject({
    method: "POST",
    url: "/api/worker/jobs/claim",
    headers: auth,
    payload: { worker: NEW_WORKER },
  });
  return r.statusCode === 200 ? r.json().job : undefined;
}
const kindsOf = async (id: string) =>
  (await player.detail(id)).steps.map((s) => s.kind);

/** The steps that have a job, in the order one worker makes them. */
const MADE: readonly StepKind[] = [
  "research",
  "script",
  "storyboard",
  "voice",
  "preview",
  "thumbnail",
  "final",
  "publish_pack",
];

describe("a Stop at every stage of a video", () => {
  test.each(MADE)(
    "while its %s is made: that ends well, and nothing follows until the owner says so",
    async (stage) => {
      const id = await byItself();
      let during: StepClaimedJob | undefined;
      for (;;) {
        const job = await claim();
        if (!job) throw new Error(`no job before the ${stage}`);
        // Pictures made ahead are no step, and nothing waits for them.
        if (job.kind === ("pictures" as string)) {
          await jobs.complete(job.id, { output: {}, assetIds: [] });
          continue;
        }
        if (job.kind === stage) {
          during = job;
          break;
        }
        await player.finish(job.kind as StepKind, job);
      }
      const told = await stop();
      expect(told.stop.at).not.toBeNull();
      // It may go on working, and its result is kept.
      const beat = await app.inject({
        method: "POST",
        url: `/api/worker/jobs/${during.id}/heartbeat`,
        headers: auth,
        payload: { attempt: during.attempt },
      });
      expect(beat.statusCode).toBeLessThan(300);
      expect(await player.finish(stage, during)).toBe("approved");
      const last = stage === "publish_pack";
      expect(told.stop.held).toBe(1);

      expect(await claim()).toBeUndefined();
      // Neither pass starts anything, nor a Studio that has just started.
      await pipeline.repair();
      await starts.due(new Date(Date.now() + HOUR));
      expect(await claim()).toBeUndefined();
      expect((await player.detail(id)).status).toBe(
        last ? "done" : "in_progress",
      );

      expect((await stop(false)).stop).toMatchObject({ at: null, held: 0 });
      if (last) return;
      const next = await claim();
      expect(next).toBeDefined();
      expect(MADE.indexOf(next!.kind as StepKind)).toBeGreaterThan(-1);
      expect(next!.kind).not.toBe(stage);
    },
    40_000,
  );

  test("in the queue, between two tries, or waiting for a limit", async () => {
    await byItself();
    await stop();
    expect(await claim()).toBeUndefined();
    await stop(false);
    const first = (await claim())!;
    await stop();
    await jobs.fail(first.id, { reason: "error", detail: "once" });
    await db().execute(
      sql`update pgboss.job set start_after = now() where state = 'retry'`,
    );
    expect(await claim()).toBeUndefined();
    await stop(false);
    const second = (await claim())!;
    expect(second).toMatchObject({ stepId: first.stepId, attempt: 2 });
    await jobs.fail(second.id, {
      reason: "usage_limit",
      detail: "",
      retryAt: new Date(Date.now() + HOUR).toISOString(),
    });
    await stop();
    await db().execute(
      sql`update pgboss.job set start_after = now() where state = 'created'`,
    );
    expect(await claim()).toBeUndefined();
    await stop(false);
    expect(await claim()).toMatchObject({ stepId: first.stepId });
  });

  test("a job whose row was in use while the Stop marked the others", async () => {
    await byItself();
    const first = (await claim())!;
    await jobs.fail(first.id, { reason: "error", detail: "once" });
    await db().execute(
      sql`update pgboss.job set start_after = now() where state = 'retry'`,
    );
    await stop();
    // A late heartbeat has the row, and lets go just before the queue is asked.
    let letGo = () => {};
    const released = new Promise<void>((r) => (letGo = r));
    let locked = () => {};
    const inUse = new Promise<void>((r) => (locked = r));
    const beat = db().transaction(async (tx) => {
      await tx.execute(
        sql`select id from pgboss.job where id = ${first.id} for update`,
      );
      locked();
      await released;
    });
    await inUse;
    const fetch = queue.fetch.bind(queue);
    const asked = vi
      .spyOn(queue, "fetch")
      .mockImplementationOnce(async (...args) => {
        letGo();
        await beat;
        return fetch(...args);
      });
    try {
      expect(await claim()).toBeUndefined();
      expect(asked).toHaveBeenCalled();
    } finally {
      letGo();
      asked.mockRestore();
    }
    // Nothing of it is used up: it goes on as the second try.
    await stop(false);
    expect(await claim()).toMatchObject({ stepId: first.stepId, attempt: 2 });
  });

  test("a Stop and a claim, or a start, at the same moment: one is first", async () => {
    await put({ dailyMax: 3 });
    for (let i = 0; i < 6; i += 1) {
      await db().delete(video);
      await db().delete(autopilotStart);
      await forgetJobs(db());
      const attempt = startByItself(
        db(),
        { what: "video", channelId, ai: () => null },
        (may) =>
          videos.makeByItself(may, {
            title: "One",
            topic: { type: "text", text: "One" },
          }),
      );
      await Promise.all([attempt, claim(), stop()]);
      // Whoever was first: from now on there is nothing.
      expect(await claim()).toBeUndefined();
      const again = startByItself(
        db(),
        { what: "topics", channelId },
        async () => 1,
      );
      expect(await again).toMatchObject({ started: false, why: "stopped" });
      await stop(false);
    }
  });
});
const put = (payload: object) => call("PUT", "/api/autopilot", payload);

describe("what the owner starts by hand", () => {
  test("before the Stop it is held as well; after it, it is made to its end", async () => {
    const before = await byHand();
    expect((await stop()).stop.held).toBe(1);
    expect(await claim()).toBeUndefined();
    const after = await byHand();
    const job = (await claim())!;
    expect(latest(await player.detail(after), "research").id).toBe(job.stepId);
    await player.finish("research", job);
    expect(await claim()).toMatchObject({ kind: "script" });
    expect(await kindsOf(before)).toEqual(["topic", "research"]);
    // Pressed once more, it holds that one too.
    expect((await stop()).stop.held).toBe(2);
    expect(await claim()).toBeUndefined();
  });

  test("a held one goes on when the owner starts it, or has a step made again; a yes is no start", async () => {
    await allAuto(db(), false);
    const id = await byHand();
    await player.work(id, "research");
    await stop();
    const gate = (payload: object) =>
      player
        .detail(id)
        .then((v) =>
          call("POST", `/api/steps/${latest(v, "research").id}/gate`, payload),
        );
    await gate({ action: "approve" });
    expect(await kindsOf(id)).toContain("script");
    expect(await claim()).toBeUndefined();
    await call("POST", `/api/videos/${id}/start`);
    const script = (await claim())!;
    expect(script).toMatchObject({ kind: "script" });
    await player.finish("script", script);
    await stop();
    const made = latest(await player.detail(id), "script");
    await call("POST", `/api/steps/${made.id}/gate`, {
      action: "regenerate",
      comment: "shorter",
    });
    const again = (await claim())!;
    expect(again).toMatchObject({ kind: "script", stepVersion: 2 });
    await jobs.fail(again.id, {
      reason: "error",
      detail: "",
      cause: "bad_input",
    });
    await stop();
    const failed = latest(await player.detail(id), "script");
    await call("POST", `/api/steps/${failed.id}/retry`);
    expect(await claim()).toMatchObject({ kind: "script", stepVersion: 3 });
  });

  test.each(["retry", "gate"] as const)(
    "a Stop pressed as soon as a %s is saved is the later one",
    async (what) => {
      await allAuto(db(), false);
      const id = await byHand();
      if (what === "gate") await player.work(id, "research");
      else
        await jobs.fail((await claim())!.id, {
          reason: "error",
          detail: "",
          cause: "bad_input",
        });
      await stop();
      const real = PipelineService.prototype[what] as (
        ...args: unknown[]
      ) => Promise<string>;
      const spy = vi
        .spyOn(PipelineService.prototype, what)
        .mockImplementationOnce(async function (
          this: PipelineService,
          ...args: unknown[]
        ) {
          const done = await real.apply(this, args);
          await stop();
          return done;
        });
      const { id: stepId } = latest(await player.detail(id), "research");
      await call(
        "POST",
        `/api/steps/${stepId}/${what}`,
        what === "gate" ? { action: "regenerate", comment: "x" } : undefined,
      );
      spy.mockRestore();
      expect(latest(await player.detail(id), "research").version).toBe(2);
      expect(await claim()).toBeUndefined();
    },
  );

  test("what the Studio does again by itself stays held", async () => {
    const id = await byHand();
    await jobs.fail((await claim())!.id, {
      reason: "error",
      detail: "",
      cause: "bad_input",
    });
    await stop();
    await pipeline.retry(latest(await player.detail(id), "research").id);
    expect(await claim()).toBeUndefined();
  });

  test("an hour that comes during the Stop starts nothing; its video starts after it", async () => {
    const hour = new Date(Date.now() + HOUR);
    const id = await byHand({ startAt: hour.toISOString() });
    expect(await awakeUntil(db())).toBeDefined();
    await stop();
    expect(await awakeUntil(db())).toBeUndefined();
    const later = new Date(hour.getTime() + HOUR);
    expect(await starts.due(later)).toEqual([]);
    await stop(false);
    expect(await starts.due(later)).toMatchObject([{ videoId: id }]);
    // Or at once, by hand, in the middle of a Stop.
    const other = await byHand({ startAt: hour.toISOString() });
    await stop();
    await call("POST", `/api/videos/${other}/start`);
    expect((await claim())!.stepId).toBe(
      latest(await player.detail(other), "research").id,
    );
  });
});

describe("searching", () => {
  test("no daily search under a Stop; one that waits is held; the owner's own runs", async () => {
    await stop();
    expect(await trends.daily()).toEqual({ started: 0, skipped: 1 });
    await stop(false);
    expect(await trends.daily()).toEqual({ started: 1, skipped: 0 });
    await stop();
    expect(await claim()).toBeUndefined();
    await db().delete(trendScan);
    await call("POST", `/api/channels/${channelId}/topics/scan`);
    expect(await claim()).toMatchObject({ kind: "trend_scan" });
  });
});

test("the pause stops the Autopilot, not the daily search of the channel", async () => {
  await db()
    .update(autopilotChannel)
    .set({ failures: 3, pausedAt: new Date() });
  const refused = await startByItself(
    db(),
    { what: "topics", channelId },
    async () => 1,
  );
  expect(refused).toMatchObject({ started: false, why: "paused" });
  expect(await trends.daily()).toEqual({ started: 1, skipped: 0 });
});

describe("one channel, and all of them", () => {
  test("the other channel goes on; both Stops have to end", async () => {
    const other = await newChannel("other");
    await byItself();
    const its = await byItself(other);
    const told = await stop(true, ofChannel());
    expect(told.stop).toMatchObject({ at: null, held: 1 });
    expect(
      told.channels.map((c) => [c.channelId, c.stoppedAt !== null]),
    ).toEqual([
      [channelId, true],
      [other, false],
    ]);
    const job = (await claim())!;
    expect(latest(await player.detail(its), "research").id).toBe(job.stepId);
    expect(await claim()).toBeUndefined();
    expect(await trends.daily()).toEqual({ started: 1, skipped: 1 });
    expect(await claim()).toMatchObject({ kind: "trend_scan" });
    await stop();
    await stop(false);
    expect(await claim()).toBeUndefined();
    await stop(false, ofChannel());
    expect(await claim()).toMatchObject({ kind: "research" });
  });

  test("a restart keeps the Stop, the pause and the count; the log has one line for each press", async () => {
    await byItself();
    await stop();
    await stop();
    await db()
      .update(autopilotChannel)
      .set({ failures: 3, pausedAt: new Date() });
    const before = await new AutopilotService(db()).overview();
    expect(before.today.started).toBe(1);
    const again = new JobQueue(fresh.url);
    const service = new JobService(db(), again);
    await service.start();
    try {
      const line = new PipelineService(db(), service);
      await new StartService(db(), line).due();
      await line.repair();
      expect(await service.claim({ waitMs: 100, pollMs: 30 })).toBeUndefined();
    } finally {
      await again.stop();
    }
    expect(await new AutopilotService(db()).overview()).toEqual(before);
    await stop(false);
    await stop(false);
    const { decisions } = await call("GET", "/api/autopilot/log");
    expect(decisions.map((d: { kind: string }) => d.kind)).toEqual([
      "resumed",
      "stopped",
      "video_started",
    ]);
  });
});

test("with every channel off and no Stop, all is as before", async () => {
  await db().delete(autopilotChannel);
  const id = await byHand();
  for (const kind of MADE) {
    const s = latest(await player.detail(id), kind);
    expect(s.status, kind).toBe("running");
    await player.work(id, kind);
  }
  expect((await player.detail(id)).status).toBe("done");
  expect(new Set(await kindsOf(id))).toEqual(new Set(STEP_KINDS));
  expect(await trends.daily()).toEqual({ started: 1, skipped: 0 });
  // The Autopilot did nothing and wrote nothing.
  for (const t of [autopilotStart, autopilotDecision, autopilotChannel])
    expect(await db().$count(t)).toBe(0);
  const [v] = await db().select().from(video).where(eq(video.id, id));
  expect(v!.byHandAt).toBeNull();
}, 40_000);

test("“Go on” from a page before the update names no Stop: refused, and nothing goes on", async () => {
  await stop(true);
  await stop(true, ofChannel());
  const pausedAt = new Date();
  await db()
    .update(autopilotChannel)
    .set({ pausedAt })
    .where(eq(autopilotChannel.channelId, channelId));
  const before = await call("GET", "/api/autopilot");
  for (const [url, payload] of [
    ["/api/autopilot/stop", { stopped: false }],
    [`${ofChannel()}/stop`, { stopped: false }],
    [`${ofChannel()}/pause`, { paused: false }],
    ["/api/posting", { stopped: false }],
  ] as const) {
    const r = await app.inject({ method: "PUT", url, payload });
    expect([url, r.statusCode]).toEqual([url, 409]);
    expect(r.json().error).toContain("Load the page again");
  }
  expect(await call("GET", "/api/autopilot")).toEqual(before);
  expect((await call("GET", "/api/posting")).stopped).toBe(true);
  // To stop needs no such word.
  await stop(true);
  await stop(false, ofChannel());
  await stop(false);
});
