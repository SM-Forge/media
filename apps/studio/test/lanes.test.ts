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
import type { ClaimedJob, Lane, StepJobKind } from "@media/schema";
import { studioStatus } from "../src/activity/runs.js";
import { runMigrations } from "../src/db/migrate.js";
import {
  channel,
  jobRun,
  step,
  trendScan,
  video,
  voiceTake,
} from "../src/db/schema.js";
import { buildServer } from "../src/index.js";
import { JOB_QUEUE, JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { TrendService } from "../src/trends/service.js";
import { VoiceService } from "../src/voices/service.js";
import { freshDatabase } from "./helpers/db.js";
import { forgetJobs } from "./helpers/jobs.js";
import { channelInput } from "./helpers/fixtures.js";

// V12-61: jobs of different lanes run side by side (TRD §7, ADR-M17).
const TOKEN = "test-worker-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const BOTH = ["claude-cli", "codex-cli"];

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let jobs: JobService;
let app: FastifyInstance;
let one: string;
let two: string;
const db = () => fresh.database.db;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url, {
    heartbeatSeconds: 10,
    monitorIntervalSeconds: 1,
    expireInSeconds: 60,
    retryDelaySeconds: 1,
  });
  jobs = new JobService(
    db(),
    queue,
    undefined,
    new TrendService(db(), queue),
    new VoiceService(db(), queue),
  );
  await jobs.start();
  app = buildServer({
    db: db(),
    jobs,
    workerToken: TOKEN,
    claimWaitMs: 0,
    claimPollMs: 20,
  });
  const rows = await db()
    .insert(channel)
    .values([channelInput("one"), channelInput("two")])
    .returning();
  [one, two] = rows.map((c) => c.id) as [string, string];
}, 60_000);

beforeEach(async () => {
  await forgetJobs(db());
  await db().delete(video);
  await db().delete(trendScan);
  await db().delete(voiceTake);
});

afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

/** A step of a new video, its job waiting; its id. */
async function queued(
  kind: StepJobKind,
  channelId = one,
  agentOrder = BOTH,
): Promise<string> {
  const [v] = await db()
    .insert(video)
    .values({
      channelId,
      title: kind,
      topic: { type: "text", text: "git undo" },
    })
    .returning();
  const [s] = await db()
    .insert(step)
    .values({ videoId: v!.id, kind, version: 1, input: { agentOrder } })
    .returning();
  await jobs.enqueueStep(s!.id);
  return s!.id;
}
const post = (url: string, payload: object = {}) =>
  app.inject({ method: "POST", url, headers: auth, payload });
/** What a claim of one lane gives, or one from an older worker, which names none. */
async function claim(lane?: Lane): Promise<ClaimedJob | undefined> {
  const r = await post(
    lane ? `/api/worker/lanes/${lane}/claim` : "/api/worker/jobs/claim",
    { worker: { runtime: "macos-gpu", measures: true } },
  );
  expect([200, 204], r.body).toContain(r.statusCode);
  return r.statusCode === 200 ? r.json().job : undefined;
}
const stepOf = (job: ClaimedJob | undefined) =>
  job && "stepId" in job ? job.stepId : undefined;
const report = async (
  job: ClaimedJob | undefined,
  what: "complete" | "fail",
  body: object,
) => {
  const r = await post(`/api/worker/jobs/${job!.id}/${what}`, {
    ...body,
    attempt: job!.attempt,
  });
  expect(r.statusCode, r.body).toBe(200);
  return r.json();
};
const limited = (job: ClaimedJob | undefined, inMs = 3_600_000) =>
  report(job, "fail", {
    reason: "usage_limit",
    detail: "every agent is limited",
    retryAt: new Date(Date.now() + inMs).toISOString(),
  });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("a lane gets its own jobs", () => {
  test("a voice, a render and two AI jobs run at once, and the status names them all", async () => {
    const ids = {
      final: await queued("final"),
      voice: await queued("voice"),
      research: await queued("research"),
      script: await queued("script"),
    };
    expect(stepOf(await claim("voice"))).toBe(ids.voice);
    expect(stepOf(await claim("render"))).toBe(ids.final);
    expect(stepOf(await claim("ai"))).toBe(ids.script);
    expect(stepOf(await claim("ai"))).toBe(ids.research);
    for (const lane of ["ai", "voice", "render"] as const)
      expect(await claim(lane)).toBeUndefined();

    const { jobs: shown, workers } = await studioStatus(db());
    expect(shown.map((j) => [j.stepId, j.state]).toSorted()).toEqual(
      Object.values(ids)
        .map((id) => [id, "running"])
        .toSorted(),
    );
    expect(workers.map((w) => w.state)).toEqual(["busy"]);
  });

  test("the order inside a lane is the queue's: the furthest video first", async () => {
    const [scan] = await db()
      .insert(trendScan)
      .values({ channelId: one, date: "2026-12-26", input: {} as never })
      .returning();
    const research = await queued("research");
    const first = await queued("script", one);
    const second = await queued("script", two);
    const pack = await queued("publish_pack");
    await queue.send({ scanId: scan!.id }, "trend_scan");
    expect((await claim("ai"))!.kind).toBe("trend_scan");
    const order = [];
    for (let i = 0; i < 4; i += 1) order.push(stepOf(await claim("ai")));
    expect(order).toEqual([pack, first, second, research]);
  });

  test("a voice test goes to the voice lane, before a voice", async () => {
    await queued("voice");
    const [take] = await db()
      .insert(voiceTake)
      .values({
        language: "en",
        text: "Hello.",
        config: {} as never,
        pace: {} as never,
        speechKey: "key",
      })
      .returning();
    await queue.send({ takeId: take!.id }, "voice_test");
    expect(await claim("ai")).toBeUndefined();
    expect((await claim("voice"))!.kind).toBe("voice_test");
    expect((await claim("voice"))!.kind).toBe("voice");
  });

  test("a lane this Studio does not know is 404, with nothing handed out", async () => {
    await queued("final");
    const r = await post("/api/worker/lanes/gpu/claim");
    expect(r.statusCode).toBe(404);
    expect(await claim("render")).toBeDefined();
  });

  test("loops that claim at the same moment never get the same job", async () => {
    const ids = await Promise.all(
      Array.from({ length: 6 }, () => queued("research")),
    );
    const got = await Promise.all(ids.map(() => claim("ai")));
    expect(got.map(stepOf).toSorted()).toEqual(ids.toSorted());
  });

  test("a claim nobody listens to any more takes nothing", async () => {
    const id = await queued("voice");
    const gone = AbortSignal.abort();
    expect(
      await jobs.claim({ waitMs: 0, pollMs: 1, signal: gone, lane: "voice" }),
    ).toBeUndefined();
    const job = await claim("voice");
    expect(stepOf(job)).toBe(id);
    expect(job!.attempt).toBe(1);
  });
});

describe("one script, one storyboard and one preview at a time in a channel", () => {
  test.each(["script", "storyboard", "preview"] as const)(
    "%s: the second waits, also when both are claimed at once; another channel does not",
    async (kind) => {
      const mine = [await queued(kind, one), await queued(kind, one)];
      const other = await queued(kind, two);
      const behind = await queued("research", one);
      const got = (await Promise.all([1, 2, 3, 4].map(() => claim("ai")))).map(
        stepOf,
      );
      // The waiting one holds back nobody behind it.
      expect(got.filter(Boolean).toSorted()).toEqual(
        [mine[0], other, behind].toSorted(),
      );
      // An older worker beside a new one keeps the rule too.
      expect(await claim()).toBeUndefined();
    },
  );

  test("the next one starts once the first is saved, and has it in its memory", async () => {
    await queued("script");
    const second = await queued("script");
    const job = await claim("ai");
    expect(await claim("ai")).toBeUndefined();
    await report(job, "complete", {
      output: {
        hooks: [
          { text: "Git can undo almost anything.", why: "promise" },
          { text: "Stop fearing git reset.", why: "fear" },
        ],
        chosenHook: 0,
        rationale: "the promise fits a beginner audience",
        sections: [{ kind: "hook", text: "Git can undo almost anything." }],
      },
      assetIds: [],
    });
    expect(stepOf(await claim("ai"))).toBe(second);
  });

  test("a script and a storyboard of one channel run together", async () => {
    await queued("script");
    await queued("storyboard");
    expect(await claim("ai")).toBeDefined();
    expect(await claim("ai")).toBeDefined();
  });

  test("a failed or stopped one lets the next go", async () => {
    await queued("script");
    const second = await queued("script");
    const third = await queued("script");
    await report(await claim("ai"), "fail", { reason: "error", detail: "x" });
    const job = await claim("ai");
    expect(stepOf(job)).toBe(second);
    expect(await claim("ai")).toBeUndefined();
    await db().transaction((tx) => jobs.stop(tx, job!.id));
    expect([third, undefined]).toContain(stepOf(await claim("ai")));
  });
});

describe("what goes wrong in one lane leaves the others alone", () => {
  test("a lost heartbeat: only that job goes back, once, to its own lane", async () => {
    const lost = await queued("final");
    await queued("voice");
    const render = await claim("render");
    const voice = await claim("voice");
    await db().execute(
      sql`update pgboss.job set heartbeat_on = now() - interval '1 hour' where id = ${render!.id}`,
    );
    let again: ClaimedJob | undefined;
    for (let i = 0; i < 100 && !again; i += 1) {
      await sleep(100);
      expect(await claim("ai")).toBeUndefined();
      expect(await claim("voice")).toBeUndefined();
      again = await claim("render");
    }
    expect(stepOf(again)).toBe(lost);
    expect(again!.attempt).toBe(2);
    const beat = (job: ClaimedJob | undefined) =>
      post(`/api/worker/jobs/${job!.id}/heartbeat`, { attempt: job!.attempt });
    expect((await beat(render)).statusCode).toBe(409);
    expect((await beat(again)).statusCode).toBe(200);
    expect((await beat(voice)).statusCode).toBe(200);
    expect(await db().select().from(jobRun)).toHaveLength(2);
  }, 30_000);
});

describe("when every agent is at its usage limit", () => {
  test("no AI job starts before the reset, for any worker; voice and render go on", async () => {
    const paused = await queued("storyboard", one);
    const waiting = await queued("research", two);
    await limited(await claim("ai"), 1_500);
    expect(await claim("ai")).toBeUndefined();
    expect(await claim()).toBeUndefined();
    const voice = await queued("voice");
    const final = await queued("final");
    expect(stepOf(await claim("voice"))).toBe(voice);
    expect(stepOf(await claim())).toBe(final);
    await sleep(1_600);
    expect(stepOf(await claim("ai"))).toBe(paused);
    expect(stepOf(await claim("ai"))).toBe(waiting);
  });

  test("the last word counts: a later limit with an earlier reset", async () => {
    await queued("research");
    await queued("research");
    const [early, late] = [await claim("ai"), await claim("ai")];
    const others = [await queued("research"), await queued("research")];
    await limited(early);
    await limited(late, 300);
    expect(await claim("ai")).toBeUndefined();
    await sleep(400);
    // One that starts does not bring the older word back.
    const got = [];
    for (let i = 0; i < 3; i += 1) got.push(stepOf(await claim("ai")));
    expect(got).toEqual([...others, stepOf(late)]);
    // The job that was told the late reset still waits for it.
    expect(await claim("ai")).toBeUndefined();
    const after = await queued("research");
    expect(stepOf(await claim("ai"))).toBe(after);
  });

  test("the owner stops the one that waits: the lane is free again", async () => {
    const paused = await queued("research");
    const next = await queued("research");
    await limited(await claim("ai"));
    expect(await claim("ai")).toBeUndefined();
    await db()
      .update(step)
      .set({ status: "failed" })
      .where(eq(step.id, paused));
    expect(stepOf(await claim("ai"))).toBe(next);
  });

  test("a channel with one agent, at its limit, does not hold the others", async () => {
    await queued("script", one, ["claude-cli"]);
    const next = await queued("research", two);
    await limited(await claim("ai"));
    expect(stepOf(await claim("ai"))).toBe(next);
  });

  test("a trend scan at the limit counts as well", async () => {
    const [scan] = await db()
      .insert(trendScan)
      .values({
        channelId: one,
        date: "2026-12-26",
        input: { agentOrder: BOTH } as never,
      })
      .returning();
    await queue.send({ scanId: scan!.id }, "trend_scan");
    await queued("research");
    await limited(await claim("ai"));
    expect(await claim("ai")).toBeUndefined();
  });
});

describe("the other side is older", () => {
  test("a worker that names no lane gets any job, in the order of before", async () => {
    const research = await queued("research");
    const voice = await queued("voice");
    const final = await queued("final");
    const script = await queued("script");
    const order = [];
    for (let i = 0; i < 4; i += 1) order.push(stepOf(await claim()));
    expect(order).toEqual([final, voice, script, research]);
    expect(await claim()).toBeUndefined();
  });

  test("jobs an older Studio left, waiting or at work, are in their lane, once, under the channel rule", async () => {
    const running = await queued("script");
    expect(stepOf(await claim("ai"))).toBe(running);
    const waiting = await queued("script");
    const final = await queued("final");
    // As an older Studio leaves them.
    await db().execute(
      sql`update pgboss.job set group_id = null where name = ${JOB_QUEUE}`,
    );
    expect(await claim("ai")).toBeUndefined();
    expect(stepOf(await claim("render"))).toBe(final);
    expect(await claim("render")).toBeUndefined();
    await db().execute(
      sql`update pgboss.job set state = 'completed' where name = ${JOB_QUEUE} and data ->> 'stepId' = ${running}`,
    );
    expect(stepOf(await claim("ai"))).toBe(waiting);
  });

  test("a job whose step is gone is dropped, and holds back nobody", async () => {
    const gone = await queued("final");
    await db().delete(step).where(eq(step.id, gone));
    const next = await queued("voice");
    expect(stepOf(await claim("voice"))).toBe(next);
    const { rows } = await db().execute(
      sql`select 1 from pgboss.job where name = ${JOB_QUEUE} and state = 'created'`,
    );
    expect(rows).toEqual([]);
  });

  test("a job whose row is in use makes a claim wait for nobody", async () => {
    const busy = await queued("final");
    const next = await queued("voice");
    await db().transaction(async (tx) => {
      await tx.execute(
        sql`select 1 from pgboss.job where name = ${JOB_QUEUE} and data ->> 'stepId' = ${busy} for update`,
      );
      expect(stepOf(await claim("voice"))).toBe(next);
      expect(await claim("render")).toBeUndefined();
    });
    expect(stepOf(await claim("render"))).toBe(busy);
  });
});
