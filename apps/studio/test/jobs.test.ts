import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { DEFAULT_AGENT_CHOICES } from "@media/schema";
import { buildServer } from "../src/index.js";
import { listEvents } from "../src/activity/events.js";
import { runMigrations } from "../src/db/migrate.js";
import { channel, settings, step, video } from "../src/db/schema.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import type { PipelineEvent } from "../src/notify/notifications.js";
import { freshDatabase } from "./helpers/db.js";
import { forgetJobs } from "./helpers/jobs.js";
import { channelInput } from "./helpers/fixtures.js";

const TOKEN = "test-worker-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const script = {
  hooks: [
    { text: "Git can undo almost anything.", why: "promise" },
    { text: "Stop fearing git reset.", why: "fear" },
  ],
  chosenHook: 0,
  rationale: "the promise fits a beginner audience",
  sections: [{ kind: "hook", text: "Git can undo almost anything." }],
};

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let jobs: JobService;
let app: FastifyInstance;
let channelId: string;
/** FR-NT-1: what the owner would be told. */
const events: PipelineEvent[] = [];
const eventsFor = (videoId: string) =>
  events.filter((e) => "videoId" in e && e.videoId === videoId);

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  // Short timings so heartbeat expiry and retries happen within the test.
  queue = new JobQueue(fresh.url, {
    heartbeatSeconds: 10,
    monitorIntervalSeconds: 1,
    expireInSeconds: 60,
    retryDelaySeconds: 1,
  });
  jobs = new JobService(fresh.database.db, queue);
  jobs.onEvent((e) => events.push(e));
  // A listener that throws never breaks the pipeline.
  jobs.onEvent(() => {
    throw new Error("listener failure");
  });
  await jobs.start();
  app = buildServer({
    db: fresh.database.db,
    jobs,
    workerToken: TOKEN,
    claimWaitMs: 1_500,
    claimPollMs: 100,
  });
  const [ch] = await fresh.database.db
    .insert(channel)
    .values(channelInput())
    .returning();
  channelId = ch!.id;
}, 60_000);

beforeEach(() => forgetJobs(db()));

afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

const db = () => fresh.database.db;
async function newVideo() {
  const [v] = await db()
    .insert(video)
    .values({
      channelId,
      title: "Git undo",
      topic: { type: "text", text: "git undo" },
    })
    .returning();
  return v!.id;
}
type Kind =
  "topic" | "research" | "script" | "storyboard" | "voice" | "preview";
async function newStep(
  kind: Kind,
  status: "pending" | "approved" = "pending",
  videoId?: string,
) {
  const [row] = await db()
    .insert(step)
    .values({
      videoId: videoId ?? (await newVideo()),
      kind,
      version: 1,
      status,
      input: { brief: kind },
    })
    .returning();
  return row!;
}
const stepRow = async (id: string) =>
  (await db().select().from(step).where(eq(step.id, id)))[0]!;
const claim = () =>
  app.inject({ method: "POST", url: "/api/worker/jobs/claim", headers: auth });
const post = (url: string, payload?: object) =>
  app.inject({ method: "POST", url, headers: auth, payload: payload ?? {} });
/** Claims until the job for `stepId` comes up (earlier tests may leave delayed retries behind). */
async function claimFor(stepId: string, tries = 40) {
  for (let i = 0; i < tries; i++) {
    const r = await claim();
    if (r.statusCode === 200 && r.json().job.stepId === stepId)
      return r.json().job;
    if (r.statusCode === 200)
      await post(`/api/worker/jobs/${r.json().job.id}/complete`, {
        output: {},
        assetIds: [],
      });
  }
  throw new Error(`no job for step ${stepId}`);
}

describe("worker auth (TRD §4.2, NFR-6)", () => {
  test("worker routes need the bearer token", async () => {
    expect(
      (await app.inject({ method: "POST", url: "/api/worker/jobs/claim" }))
        .statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/worker/jobs/claim",
          headers: { authorization: "Bearer wrong" },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/worker/jobs/claim",
          headers: { authorization: TOKEN },
        })
      ).statusCode,
    ).toBe(401);
  });
  test("without a configured token every worker call is refused", async () => {
    const closed = buildServer({ jobs });
    expect(
      (
        await closed.inject({
          method: "POST",
          url: "/api/worker/jobs/claim",
          headers: auth,
        })
      ).statusCode,
    ).toBe(401);
  });
  test("without a queue the worker routes answer 503", async () => {
    const noQueue = buildServer({ workerToken: TOKEN });
    expect(
      (
        await noQueue.inject({
          method: "POST",
          url: "/api/worker/jobs/claim",
          headers: auth,
        })
      ).statusCode,
    ).toBe(503);
  });
});

describe("claim, heartbeat, complete (V1-06)", () => {
  test("an empty queue answers 204 after the long-poll", async () => {
    const started = Date.now();
    expect((await claim()).statusCode).toBe(204);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_000);
  });

  test("a job carries the models and efforts as the owner has them when it is claimed (FR-PL-11)", async () => {
    const put = (agents: unknown) =>
      app.inject({ method: "PUT", url: "/api/settings", payload: { agents } });
    const mine = {
      ...DEFAULT_AGENT_CHOICES,
      script: {
        ...DEFAULT_AGENT_CHOICES.script,
        "codex-cli": { model: "gpt-6-luna", effort: "low" },
      },
    };
    const s = await newStep("script");
    await jobs.enqueueStep(s.id);
    expect((await put(mine)).json().agents).toEqual(mine);
    expect((await claimFor(s.id)).agents).toEqual(mine);
    expect((await put({ script: mine.script })).statusCode).toBe(422);
    expect((await put(DEFAULT_AGENT_CHOICES)).json().agents).toEqual(
      DEFAULT_AGENT_CHOICES,
    );
  });

  test("a queued step is claimed, heartbeated and completed; a duplicate complete is a no-op", async () => {
    const s = await newStep("script");
    await jobs.enqueueStep(s.id);
    expect((await stepRow(s.id)).status).toBe("running");

    const job = await claimFor(s.id);
    expect(job).toMatchObject({
      kind: "script",
      stepId: s.id,
      stepVersion: 1,
      attempt: 1,
      input: { brief: "script" },
    });
    expect((await post(`/api/worker/jobs/${job.id}/heartbeat`)).json()).toEqual(
      { status: "ok" },
    );

    const invalid = await post(`/api/worker/jobs/${job.id}/complete`, {
      output: { hooks: [] },
      assetIds: [],
    });
    expect(invalid.statusCode).toBe(422);
    expect((await stepRow(s.id)).status).toBe("running");
    expect(
      (await post(`/api/worker/jobs/${job.id}/complete`, { output: script }))
        .statusCode,
    ).toBe(422);
    expect(
      (
        await post(`/api/worker/jobs/${job.id}/complete`, {
          output: script,
          assetIds: [randomUUID()],
        })
      ).statusCode,
    ).toBe(422);

    const done = await post(`/api/worker/jobs/${job.id}/complete`, {
      output: script,
      assetIds: [],
    });
    expect(done.json()).toEqual({
      status: "completed",
      stepStatus: "waiting_owner",
    });
    const after = await stepRow(s.id);
    expect(after.output).toEqual(script);
    expect(eventsFor(s.videoId)).toEqual([
      { type: "gate", videoId: s.videoId, kind: "script" },
    ]);

    // Duplicate complete: nothing changes, even with a different output.
    const dup = await post(`/api/worker/jobs/${job.id}/complete`, {
      output: { ...script, rationale: "changed" },
      assetIds: [],
    });
    expect(dup.statusCode).toBe(200);
    expect(dup.json()).toEqual({ status: "ignored" });
    expect(await stepRow(s.id)).toEqual(after);
    expect(eventsFor(s.videoId)).toHaveLength(1);

    expect(
      (await post(`/api/worker/jobs/${job.id}/heartbeat`)).statusCode,
    ).toBe(409);
  });

  test("unknown jobs are 404", async () => {
    expect(
      (
        await post(`/api/worker/jobs/${randomUUID()}/complete`, {
          output: script,
          assetIds: [],
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await post(`/api/worker/jobs/${randomUUID()}/fail`, {
          reason: "error",
          detail: "x",
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await post(`/api/worker/jobs/not-a-uuid/heartbeat`)).statusCode,
    ).toBe(404);
  });

  test("in global auto, completion approves and marks later steps stale (FR-PL-5, FR-PL-6)", async () => {
    await db().update(settings).set({ globalAuto: true });
    try {
      const later = await newStep("storyboard", "approved");
      const s = await newStep("script", "pending", later.videoId);
      await db().update(step).set({ version: 2 }).where(eq(step.id, s.id)); // a regenerated script
      await jobs.enqueueStep(s.id);
      const job = await claimFor(s.id);
      expect(job.stepVersion).toBe(2);
      const done = await post(`/api/worker/jobs/${job.id}/complete`, {
        output: script,
        assetIds: [],
      });
      expect(done.json()).toEqual({
        status: "completed",
        stepStatus: "approved",
      });
      expect(await stepRow(later.id)).toMatchObject({
        status: "stale",
        stale: true,
      });
    } finally {
      await db().update(settings).set({ globalAuto: false });
    }
  });

  test("a job for an outdated step version is dropped at claim", async () => {
    const s = await newStep("voice");
    await jobs.enqueueStep(s.id);
    await db()
      .update(step)
      .set({ version: 2, status: "pending" })
      .where(eq(step.id, s.id));
    expect((await claim()).statusCode).toBe(204);
  });

  test("a gate-only step cannot be queued", async () => {
    const topic = await newStep("topic");
    await expect(jobs.enqueueStep(topic.id)).rejects.toThrow(/has no job/);
    await expect(jobs.enqueueStep(randomUUID())).rejects.toThrow(
      /unknown step/,
    );
  });
});

describe("failures and retries (TRD §6)", () => {
  test("two automatic retries, then failed", async () => {
    const s = await newStep("voice");
    await jobs.enqueueStep(s.id);
    for (const [attempt, status] of [
      [1, "running"],
      [2, "running"],
      [3, "failed"],
    ] as const) {
      const job = await claimFor(s.id);
      expect(job.attempt).toBe(attempt);
      const r = await post(`/api/worker/jobs/${job.id}/fail`, {
        reason: "error",
        detail: "ffmpeg exited 1",
      });
      expect(r.json()).toEqual({ status: "recorded", stepStatus: status });
      // FR-NT-1: only the final failure is announced.
      expect(eventsFor(s.videoId)).toHaveLength(status === "failed" ? 1 : 0);
    }
    expect((await stepRow(s.id)).status).toBe("failed");
    expect(eventsFor(s.videoId)).toEqual([
      { type: "failed", videoId: s.videoId, kind: "voice", reason: "error" },
    ]);
  }, 30_000);

  test("a failure that cannot fix itself is not tried again, and says why by its code", async () => {
    const s = await newStep("voice");
    await jobs.enqueueStep(s.id);
    const job = await claimFor(s.id);
    const failure = {
      reason: "error",
      detail: "WHISPER_MODEL is not set on this worker",
      cause: "worker_setup",
    };
    const r = await post(`/api/worker/jobs/${job.id}/fail`, failure);
    expect(r.json()).toEqual({ status: "recorded", stepStatus: "failed" });
    expect((await stepRow(s.id)).failure).toEqual(failure);
    expect((await queue.getJob(job.id))!.state).toBe("completed");
    expect(eventsFor(s.videoId)).toEqual([
      {
        type: "failed",
        videoId: s.videoId,
        kind: "voice",
        reason: "error",
        cause: "worker_setup",
      },
    ]);
    // NFR-5: the event has the code, not the text.
    const [failed] = (await listEvents(db(), { videoId: s.videoId, limit: 10 }))
      .events;
    expect(failed).toMatchObject({
      type: "step_failed",
      data: { reason: "error", attempt: 1, cause: "worker_setup" },
    });
    expect(JSON.stringify(failed)).not.toContain("WHISPER");
  });

  test("a cause this Studio does not know yet counts as an ordinary failure", async () => {
    const s = await newStep("voice");
    await jobs.enqueueStep(s.id);
    const job = await claimFor(s.id);
    const r = await post(`/api/worker/jobs/${job.id}/fail`, {
      reason: "error",
      detail: "new",
      cause: "from_a_newer_worker",
    });
    expect(r.json()).toEqual({ status: "recorded", stepStatus: "running" });
    expect((await stepRow(s.id)).failure).toEqual({
      reason: "error",
      detail: "new",
    });
    // Its retry would come first in a later test: voice goes before script.
    await queue.cancel(job.id);
  });

  test("a usage-limit failure pauses the step and resumes it at retryAt", async () => {
    const s = await newStep("script");
    await jobs.enqueueStep(s.id);
    const job = await claimFor(s.id);
    const bad = await post(`/api/worker/jobs/${job.id}/fail`, {
      reason: "usage_limit",
      detail: "limited",
    });
    expect(bad.statusCode).toBe(422);
    const retryAt = new Date(Date.now() + 1_000).toISOString();
    const r = await post(`/api/worker/jobs/${job.id}/fail`, {
      reason: "usage_limit",
      detail: "all agents limited",
      retryAt,
    });
    expect(r.json()).toEqual({
      status: "recorded",
      stepStatus: "paused_usage_limit",
    });
    expect(eventsFor(s.videoId)).toEqual([
      { type: "usage_limit", videoId: s.videoId, kind: "script", retryAt },
    ]);

    // V12-41: it comes back at its place, before an earlier step of another
    // video that waited all along.
    const waiting = await newStep("research");
    await jobs.enqueueStep(waiting.id);
    await new Promise((r) => setTimeout(r, 1_200));
    const resumed = (await claim()).json().job;
    expect(resumed).toMatchObject({ stepId: s.id });
    expect(resumed.id).not.toBe(job.id);
    expect(resumed.attempt).toBe(1); // a pause uses up no retry
    expect((await stepRow(s.id)).status).toBe("running");
  }, 30_000);

  test("an expired heartbeat re-queues the job", async () => {
    const s = await newStep("storyboard");
    await jobs.enqueueStep(s.id);
    const job = await claimFor(s.id);
    // No heartbeat: after heartbeatSeconds (10 s here, 120 s in production) pg-boss re-queues it.
    await expect
      .poll(async () => (await queue.getJob(job.id))?.state, {
        timeout: 25_000,
        interval: 500,
      })
      .toBe("retry");
    expect(
      (await post(`/api/worker/jobs/${job.id}/heartbeat`)).statusCode,
    ).toBe(409);
    const again = await claimFor(s.id);
    expect(again).toMatchObject({ id: job.id, attempt: 2 });
    expect((await stepRow(s.id)).status).toBe("running");
  }, 40_000);

  test("a job that used up its retries without a report fails its step", async () => {
    const s = await newStep("voice");
    await jobs.enqueueStep(s.id);
    await jobs.retriesExhausted({ stepId: s.id, stepVersion: 1 });
    expect((await stepRow(s.id)).status).toBe("failed");
    // An outdated report changes nothing.
    await jobs.retriesExhausted({ stepId: s.id, stepVersion: 1 });
    expect((await stepRow(s.id)).status).toBe("failed");
    expect(eventsFor(s.videoId)).toEqual([
      { type: "failed", videoId: s.videoId, kind: "voice", reason: "timeout" },
    ]);
  });
});
