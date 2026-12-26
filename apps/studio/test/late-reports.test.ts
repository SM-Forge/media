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
    undefined,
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
      // Only the late one is sent: a real take uploads its audio.
      output: {
        audioAssetId: id,
        speechAssetId: id,
        durationMs: 1_000,
        integratedLufs: -14,
        longestGapMs: 0,
        wordsPerMinute: 150,
      },
    };
  },
  style: async () => {
    const [row] = await db()
      .insert(styleRun)
      .values({ channelId, input: { referenceAssetIds: [] } as never })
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

/** Attempt 1 is claimed, taken back as after missed heartbeats, and attempt 2 claimed. */
async function takenBack(kind: JobKind) {
  const made = await cases[kind]!();
  await queue.send(made.payload, kind);
  const first = await claim();
  expect(first.reportsAttempt).toBe(true);
  expect(first.job.attempt).toBe(1);
  await queue.fail(first.job.id, {});
  const second = await claim();
  expect(second.job).toMatchObject({ id: first.job.id, attempt: 2 });
  const url = (what: string) => `/api/worker/jobs/${first.job.id}/${what}`;
  return { ...made, jobId: first.job.id, url };
}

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

test.each(["script", "trend_scan", "style"] as const)(
  "the current attempt of a %s job completes it, in the queue too",
  async (kind) => {
    const { url, jobId, output } = await takenBack(kind);
    const done = await post(url("complete"), {
      output,
      assetIds: [],
      attempt: 2,
    });
    expect(done.statusCode).toBe(kind === "style" ? 422 : 200);
    expect((await jobOf(jobId)).state).toBe(
      kind === "style" ? "active" : "completed",
    );
  },
  30_000,
);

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
