import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import type { ClaimedJob, JobKind, JobPayload } from "@media/schema";
import { runMigrations } from "../src/db/migrate.js";
import {
  asset,
  channel,
  event,
  jobRun,
  step,
  styleRun,
  trendScan,
  video,
  voiceTake,
} from "../src/db/schema.js";
import { buildServer } from "../src/index.js";
import { JOB_QUEUE, JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import type { AssetService } from "../src/storage/assets.js";
import { StyleService } from "../src/styles/service.js";
import { TrendService } from "../src/trends/service.js";
import { VoiceService } from "../src/voices/service.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import { freshStore } from "./helpers/storage.js";
import { styleOutput } from "./helpers/style.js";

const TOKEN = "test-worker-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const id = "3f4c1a52-6a2b-4a53-9a0e-6f0c2b7e1d10";

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let app: FastifyInstance;
let channelId: string;

const db = () => fresh.database.db;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url, {
    heartbeatSeconds: 60,
    monitorIntervalSeconds: 1,
    expireInSeconds: 600,
    retryDelaySeconds: 1,
  });
  const jobs = new JobService(
    db(),
    queue,
    // Every upload is there.
    { verify: async () => undefined } as unknown as AssetService,
    new TrendService(db(), queue),
    new VoiceService(db(), queue),
    new StyleService(db(), queue, { store: await freshStore() }),
  );
  await jobs.start();
  app = buildServer({
    db: db(),
    jobs,
    workerToken: TOKEN,
    claimWaitMs: 8_000,
    claimPollMs: 100,
  });
  const [ch] = await db().insert(channel).values(channelInput()).returning();
  channelId = ch!.id;
  await db()
    .insert(asset)
    .values({
      id,
      kind: "voice_take",
      objectKey: `60d/${id}`,
      ttlClass: "60d",
      bytes: 1,
      sha256: "a".repeat(64),
      mime: "audio/wav",
    });
}, 60_000);

// A job left to retry would be the next test's claim.
beforeEach(async () => {
  await db().execute(sql`delete from pgboss.job where name = ${JOB_QUEUE}`);
});

afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

/** A job of one kind, what it is about, and a result the Studio takes. */
interface Case {
  payload: JobPayload;
  state: () => Promise<{ status: string; failure: unknown }>;
  output: unknown;
  assetIds?: string[];
}

const cases: Partial<Record<JobKind, () => Promise<Case>>> = {
  script: async () => {
    const [v] = await db()
      .insert(video)
      .values({
        channelId,
        title: "Git undo",
        topic: { type: "text", text: "git undo" },
      })
      .returning();
    const [s] = await db()
      .insert(step)
      .values({
        videoId: v!.id,
        kind: "script",
        version: 1,
        status: "running",
        input: {},
      })
      .returning();
    return {
      payload: { stepId: s!.id, stepVersion: 1 },
      state: async () =>
        (await db().select().from(step).where(eq(step.id, s!.id)))[0]!,
      output: {
        hooks: [
          { text: "Git can undo almost anything.", why: "promise" },
          { text: "Stop fearing git reset.", why: "fear" },
        ],
        chosenHook: 0,
        rationale: "the promise fits a beginner audience",
        sections: [{ kind: "hook", text: "Git can undo almost anything." }],
      },
    };
  },
  trend_scan: async () => {
    const [row] = await db()
      .insert(trendScan)
      .values({ channelId, date: "2026-12-26", input: {} as never })
      .returning();
    return {
      payload: { scanId: row!.id },
      state: async () =>
        (
          await db().select().from(trendScan).where(eq(trendScan.id, row!.id))
        )[0]!,
      output: { topics: [], candidates: 0, sources: [] },
    };
  },
  voice_test: async () => {
    const [row] = await db()
      .insert(voiceTake)
      .values({
        language: "en",
        text: "Git can undo almost anything.",
        config: {} as never,
        pace: {} as never,
        speechKey: "key",
      })
      .returning();
    return {
      payload: { takeId: row!.id },
      state: async () =>
        (
          await db().select().from(voiceTake).where(eq(voiceTake.id, row!.id))
        )[0]!,
      output: {
        audioAssetId: id,
        speechAssetId: id,
        durationMs: 1_000,
        integratedLufs: -14,
        longestGapMs: 0,
        wordsPerMinute: 150,
      },
      assetIds: [id],
    };
  },
  style: async () => {
    const [row] = await db()
      .insert(styleRun)
      .values({
        channelId,
        input: { referenceAssetIds: [id, id, id] } as never,
      })
      .returning();
    return {
      payload: { styleRunId: row!.id },
      state: async () =>
        (
          await db().select().from(styleRun).where(eq(styleRun.id, row!.id))
        )[0]!,
      output: styleOutput(),
    };
  },
};

const post = (url: string, payload: object = {}) =>
  app.inject({ method: "POST", url, headers: auth, payload });

async function claim() {
  const response = await post("/api/worker/jobs/claim");
  return response.json() as { job: ClaimedJob; reportsAttempt: boolean };
}

/** Attempt 1 is claimed and taken back, as after missed heartbeats: the job waits for its retry. */
async function waitsForRetry(kind: JobKind) {
  const made = await cases[kind]!();
  await queue.send(made.payload, kind);
  const first = await claim();
  expect(first.reportsAttempt).toBe(true);
  expect(first.job.attempt).toBe(1);
  await queue.fail(first.job.id, {});
  const url = (what: string) => `/api/worker/jobs/${first.job.id}/${what}`;
  return { ...made, jobId: first.job.id, url };
}

/** The same, and attempt 2 is claimed. */
async function takenBack(kind: JobKind) {
  const made = await waitsForRetry(kind);
  const second = await claim();
  expect(second.job).toMatchObject({ id: made.jobId, attempt: 2 });
  return made;
}

/** The jobs in the queue that can still run, and when. */
const liveJobs = async () =>
  (
    await db().execute<{ id: string; state: string; start_after: string }>(
      sql`select id, state::text, start_after from pgboss.job
          where name = ${JOB_QUEUE} and state in ('created', 'retry', 'active')`,
    )
  ).rows;

const jobOf = async (jobId: string) => {
  const job = await queue.getJob(jobId);
  return { state: job!.state, retryCount: job!.retryCount };
};
const runOf = async (jobId: string) =>
  (await db().select().from(jobRun).where(eq(jobRun.jobId, jobId)))[0];
const events = async () => (await db().select().from(event)).length;

describe.each(Object.keys(cases) as JobKind[])(
  "a late report of attempt 1 of a %s job",
  (kind) => {
    test("changes nothing for attempt 2", async () => {
      const { url, jobId, state, output } = await takenBack(kind);
      const before = { row: await state(), events: await events() };

      const beat = await post(url("heartbeat"), {
        attempt: 1,
        progress: { phase: "rendering" },
      });
      expect(beat.statusCode).toBe(409);
      for (const [what, body] of [
        ["complete", { output, assetIds: [] }],
        ["fail", { reason: "error", detail: "late" }],
        [
          "fail",
          {
            reason: "usage_limit",
            detail: "late",
            retryAt: "2027-01-01T00:00:00.000Z",
          },
        ],
      ] as const) {
        const late = await post(url(what), { ...body, attempt: 1 });
        expect(late.json()).toEqual({ status: "ignored" });
      }

      expect(await state()).toEqual(before.row);
      expect(await events()).toBe(before.events);
      expect(await jobOf(jobId)).toEqual({ state: "active", retryCount: 1 });
      expect(await runOf(jobId)).toMatchObject({ attempt: 2, phase: null });

      // Attempt 2 is heard.
      expect((await post(url("heartbeat"), { attempt: 2 })).statusCode).toBe(
        200,
      );
      const failed = await post(url("fail"), {
        reason: "error",
        detail: "attempt 2",
        attempt: 2,
      });
      expect(failed.json()).toMatchObject({ status: "recorded" });
      expect((await jobOf(jobId)).state).toBe("retry");
    }, 30_000);

    test("a worker that sends no attempt is taken at its word", async () => {
      const { url, jobId, state } = await takenBack(kind);
      expect((await post(url("heartbeat"))).statusCode).toBe(200);
      const failed = await post(url("fail"), { reason: "error", detail: "x" });
      expect(failed.json()).toMatchObject({ status: "recorded" });
      expect((await state()).failure).toMatchObject({ detail: "x" });
      expect((await jobOf(jobId)).state).toBe("retry");
    }, 30_000);
  },
);

const kinds = Object.keys(cases) as JobKind[];
/** The status after a result: a step stops at its gate. */
const ended = (kind: JobKind) => (kind === "script" ? "waiting_owner" : "done");
const retryAt = "2027-01-01T00:00:00.000Z";
const limit = { reason: "usage_limit", detail: "all limited", retryAt };

test.each(kinds)(
  "the current attempt of a %s job completes it, in the queue too",
  async (kind) => {
    const { url, jobId, output, state, assetIds = [] } = await takenBack(kind);
    const body = { output, assetIds, attempt: 2 };
    const done = await post(url("complete"), body);
    expect(done.json()).toMatchObject({ status: "completed" });
    expect((await state()).status).toBe(ended(kind));
    expect((await jobOf(jobId)).state).toBe("completed");
  },
  30_000,
);

describe("between a take-back and the next claim", () => {
  test.each(kinds)(
    "the result of a %s job counts, and its retry does not run",
    async (kind) => {
      const made = await waitsForRetry(kind);
      const { url, jobId, output, state, assetIds = [] } = made;
      expect((await jobOf(jobId)).state).toBe("retry");
      const body = { output, assetIds, attempt: 1 };
      const done = await post(url("complete"), body);
      expect(done.json()).toMatchObject({ status: "completed" });
      expect((await state()).status).toBe(ended(kind));
      expect(await liveJobs()).toEqual([]);
    },
    30_000,
  );

  test.each(["script", "trend_scan", "style"] as const)(
    "a usage limit pauses a %s job, and leaves only the job for the reset",
    async (kind) => {
      const { url, jobId, state } = await waitsForRetry(kind);
      const late = await post(url("fail"), { ...limit, attempt: 1 });
      expect(late.json()).toMatchObject({ status: "recorded" });
      expect((await state()).status).toBe("paused_usage_limit");
      const live = await liveJobs();
      expect(live).toHaveLength(1);
      expect(live[0]!.id).not.toBe(jobId);
      expect(new Date(live[0]!.start_after)).toEqual(new Date(retryAt));
    },
    30_000,
  );

  test("a failure that a retry cannot mend ends the job", async () => {
    const { url, state } = await waitsForRetry("script");
    const lasting = { reason: "error", detail: "x", cause: "bad_input" };
    await post(url("fail"), { ...lasting, attempt: 1 });
    expect((await state()).status).toBe("failed");
    expect(await liveJobs()).toEqual([]);
  }, 30_000);

  test("a report that changes nothing leaves the retry in the queue", async () => {
    const { payload, state } = await cases.trend_scan!();
    await queue.send(payload, "trend_scan");
    const { job } = await claim();
    const url = `/api/worker/jobs/${job.id}/fail`;
    const failed = { reason: "error", detail: "x", attempt: 1 };
    await post(url, failed);
    // The scan is queued again: without its job it would wait for ever.
    const again = await post(url, { ...limit, attempt: 1 });
    expect(again.json()).toEqual({ status: "ignored" });
    expect((await state()).status).toBe("queued");
    expect(await liveJobs()).toMatchObject([{ id: job.id, state: "retry" }]);
  }, 30_000);

  test("a result that arrives while the take-back commits counts", async () => {
    const { payload, output, state } = await cases.script!();
    await queue.send(payload, "script");
    const { job } = await claim();
    let done: ReturnType<typeof post> | undefined;
    await db().transaction(async (tx) => {
      await queue.fail(job.id, {}, tx);
      const body = { output, assetIds: [], attempt: 1 };
      done = post(`/api/worker/jobs/${job.id}/complete`, body).then((r) => r);
      const waiting = sql`select 1 from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`;
      await expect
        .poll(async () => (await db().execute(waiting)).rows.length, {
          timeout: 5_000,
        })
        .toBe(1);
    });
    expect((await done!).json()).toMatchObject({ status: "completed" });
    expect((await state()).status).toBe("waiting_owner");
    expect(await liveJobs()).toEqual([]);
  }, 30_000);
});

test("the job cannot move while a report of it is applied", async () => {
  const { payload } = await cases.script!();
  await queue.send(payload, "script");
  const { job } = await claim();
  let moved = false;
  let expiry: Promise<unknown> | undefined;
  await db().transaction(async (tx) => {
    expect(await queue.isAttempt(job.id, 1, tx)).toBe(true);
    expiry = queue.fail(job.id, {}).then(() => (moved = true));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(moved).toBe(false);
  });
  await expiry;
  expect((await jobOf(job.id)).state).toBe("retry");
}, 30_000);
