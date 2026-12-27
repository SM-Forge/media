import { readFileSync } from "node:fs";
import {
  DrawingInput,
  DrawingRequest,
  StoryboardInput,
  StoryboardOutput,
  type Drawing,
  type StepClaimedJob,
  type WorkerInfo,
} from "@media/schema";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { studioStatus } from "../src/activity/runs.js";
import { runMigrations } from "../src/db/migrate.js";
import { channel, event, jobRun, step, video } from "../src/db/schema.js";
import { FAILED_QUEUE, JOB_QUEUE, JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import type { PipelineEvent } from "../src/notify/notifications.js";
import { PipelineService } from "../src/pipeline/service.js";
import type { AssetService } from "../src/storage/assets.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import { forgetJobs } from "./helpers/jobs.js";

// V12-62 (FR-SB-6): the plan of a storyboard is saved first, then each drawing
// is a job of its own. The step stays one row, `running` until the last one.

const fixture = (path: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../../worker/test/fixtures/${path}.json`, import.meta.url),
      "utf8",
    ),
  );
const NOW: WorkerInfo = {
  runtime: "linux-cpu",
  keepsDrawings: true,
  drawsApart: true,
};
const OLDER: WorkerInfo = { runtime: "macos-gpu", keepsDrawings: true };

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let jobs: JobService;
let pipeline: PipelineService;
let channelId: string;
let told: PipelineEvent[] = [];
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
  // Every upload is there: only what an answer names matters here.
  const assets = { verify: async () => undefined } as unknown as AssetService;
  jobs = new JobService(db(), queue, assets);
  jobs.onEvent((e) => told.push(e));
  pipeline = new PipelineService(db(), jobs);
  await jobs.start();
  const [c] = await db().insert(channel).values(channelInput()).returning();
  channelId = c!.id;
}, 60_000);
beforeEach(async () => {
  await forgetJobs(db());
  await db().delete(video);
  told = [];
});
afterAll(async () => {
  await queue?.stop();
  await fresh?.drop();
});

const drawing = (idea: string): Drawing => ({
  idea,
  ground: "look",
  light: "#ffffff",
  svg: '<svg viewBox="0 0 1080 1920"><rect width="9" height="9"/></svg>',
  moves: [],
  loops: [],
  finish: [],
  particles: [],
  words: [],
  camera: [],
});
/** The scenes the plan has drawn. */
const AT = [1, 7];
const planned = () => {
  const b = StoryboardOutput.parse(fixture("storyboard/plan"));
  b.plan.channelId = channelId;
  return b;
};
/** A plan as the worker answers it: two drawings asked for, none made. */
function draft() {
  const output = planned();
  for (const i of AT) {
    const s = output.plan.scenes[i]!;
    s.props = {
      brief: `The inside of a lock while its key turns (${i})`,
      instead: { scene: s.scene, props: s.props },
    } satisfies DrawingRequest;
    s.scene = "drawing@1";
  }
  return { ...output, toDraw: AT.map((i) => output.plan.scenes[i]!.id) };
}

/** A video of the channel whose storyboard waits for its worker; the step's id. */
async function queued(title = "Locks", auto = false): Promise<string> {
  const [v] = await db()
    .insert(video)
    .values({
      channelId,
      title,
      topic: { type: "text", text: "x" },
      ...(auto && { modes: { storyboard: "auto" as const } }),
    })
    .returning();
  const row = { videoId: v!.id, version: 1, status: "approved" as const };
  const input = StoryboardInput.parse({
    channelId,
    language: "en",
    script: fixture("script/en-script"),
    styleMd: "",
    captionStyle: "pop",
    agentOrder: ["claude-cli"],
    comment: null,
  });
  const steps = await db()
    .insert(step)
    .values([
      { ...row, kind: "topic", output: { title, type: "text", text: "x" } },
      { ...row, kind: "research", output: fixture("research/text-brief") },
      { ...row, kind: "script", output: input.script },
      { ...row, kind: "storyboard", status: "pending", input },
    ])
    .returning();
  await jobs.enqueueStep(steps[3]!.id);
  return steps[3]!.id;
}
const claim = async (worker = NOW, waitMs = 0) =>
  (await jobs.claim({ waitMs, pollMs: 50, worker, lane: "ai" })) as
    StepClaimedJob | undefined;
const complete = (job: StepClaimedJob, output: unknown) =>
  jobs.complete(job.id, { output, assetIds: [], attempt: job.attempt });
const fail = (job: StepClaimedJob, body: object) =>
  jobs.fail(job.id, { detail: "x", attempt: job.attempt, ...body });
const at = async (id: string) =>
  (await db().select().from(step).where(eq(step.id, id)))[0]!;
const scenesOf = async (id: string) =>
  StoryboardOutput.parse((await at(id)).output).plan.scenes;
const ideaIn = (s: { props?: unknown }) =>
  (s.props as { drawing?: Drawing }).drawing?.idea;
const sceneOf = (job: StepClaimedJob) => DrawingInput.parse(job.input).sceneId;

/** A storyboard whose plan is saved, and its two drawings at work. */
async function drawingNow(title?: string, auto?: boolean) {
  const id = await queued(title, auto);
  const plan = await claim();
  await complete(plan!, draft());
  const one = (await claim())!;
  const two = (await claim())!;
  return { id, plan: plan!, one, two };
}

test("the plan is saved before the first drawing, and the channel's next video reads it at once", async () => {
  const id = await queued();
  const next = await queued("Keys");
  const job = await claim();
  expect(job!.input).toMatchObject({ drawsApart: true });
  expect(await claim()).toBeUndefined();
  expect(await complete(job!, draft())).toEqual({
    status: "completed",
    stepStatus: "running",
  });

  // The drawings go first: they finish a video.
  const one = (await claim())!;
  expect([one.kind, one.stepId, one.attempt]).toEqual(["drawing", id, 1]);
  const other = (await db().execute(
    sql`update pgboss.job set priority = 0 where name = ${JOB_QUEUE} and data ->> 'sceneId' is not null and state = 'created'`,
  ))!;
  expect(other.rowCount).toBe(1);
  // Its plan does not wait for them.
  const second = (await claim())!;
  expect([second.kind, second.stepId]).toEqual(["storyboard", next]);
  expect(StoryboardInput.parse(second.input).recent).toMatchObject([
    { title: "Locks", scenes: expect.arrayContaining(["drawing"]) },
  ]);
  expect((await claim())!.kind).toBe("drawing");
});

test("nobody takes a half-made storyboard for a whole one", async () => {
  const { id, one, two } = await drawingNow();
  await complete(one, { drawing: drawing("a") });
  const row = await at(id);
  expect([row.status, row.output]).toEqual(["running", null]);
  await expect(pipeline.gate(id, { action: "approve" })).rejects.toThrow(
    /running/,
  );
  expect(told).toEqual([]);
  await complete(two, { drawing: drawing("b") });
  expect((await at(id)).status).toBe("waiting_owner");
  expect((await at(id)).draft).toBeNull();
  expect(told).toMatchObject([{ type: "gate", kind: "storyboard" }]);
  const scenes = await scenesOf(id);
  expect(AT.map((i) => ideaIn(scenes[i]!)).toSorted()).toEqual(["a", "b"]);
  // The same with one row on the activity page, and nothing left behind.
  expect(await db().select().from(jobRun)).toEqual([]);
  await pipeline.gate(id, { action: "approve" });
  expect((await at(id)).status).toBe("approved");
});

test("two drawings that end at the same moment finish the step once", async () => {
  for (let round = 0; round < 12; round += 1) {
    told = [];
    // On auto, finishing also starts the next step: it must start once.
    const { id, one, two } = await drawingNow(`Round ${round}`, true);
    const results = await Promise.all([
      complete(one, { drawing: drawing("a") }),
      round % 2
        ? complete(two, { drawing: drawing("b") })
        : fail(two, { reason: "error", cause: "worker_setup" }),
    ]);
    expect(
      results.map((r) => "stepStatus" in r && r.stepStatus).toSorted(),
    ).toEqual(["approved", "running"]);
    const row = await at(id);
    expect([row.status, row.draft]).toEqual(["approved", null]);
    const drawn = (await scenesOf(id)).map(ideaIn).filter(Boolean);
    expect(drawn.toSorted()).toEqual(round % 2 ? ["a", "b"] : ["a"]);
    const ended = await db()
      .select()
      .from(event)
      .where(
        and(
          eq(event.videoId, row.videoId),
          eq(event.type, "step_auto_approved"),
        ),
      );
    expect(ended).toHaveLength(1);
    const after = await db()
      .select({ kind: step.kind, version: step.version })
      .from(step)
      .where(and(eq(step.videoId, row.videoId), eq(step.kind, "voice")));
    expect(after).toHaveLength(1);
    await db().delete(video);
    await forgetJobs(db());
  }
}, 60_000);

test("a drawing that says why it failed gives its place to the scene planned instead", async () => {
  const { id, one, two } = await drawingNow();
  await complete(one, { failed: "it has only 12 shapes" });
  await complete(two, { drawing: drawing("b") });
  const scenes = await scenesOf(id);
  const i = scenes.findIndex((s) => s.id === sceneOf(one));
  const { scene, props } = planned().plan.scenes[i]!;
  expect(scenes[i]).toMatchObject({ scene, props });
  expect((await at(id)).status).toBe("waiting_owner");
});

const HOUR = 3_600_000;
const inAnHour = () => new Date(Date.now() + HOUR).toISOString();
/** The limit is over: what waits for it may start. */
const reset = () =>
  db().execute(
    sql`update pgboss.job set start_after = now() where name = ${JOB_QUEUE} and state = 'created'`,
  );
const paused = { status: "recorded", stepStatus: "paused_usage_limit" };

test("at a limit the drawings wait, and their storyboard says so (V12-80)", async () => {
  const { id, one, two } = await drawingNow();
  const retryAt = inAnHour();
  const limit = { reason: "usage_limit", retryAt };
  expect(await fail(one, limit)).toEqual(paused);
  expect(await fail(two, limit)).toEqual(paused);
  // Said twice, it counts once.
  expect(await fail(two, limit)).toEqual({ status: "ignored" });
  const row = await at(id);
  expect([row.status, row.draft!.toDraw]).toEqual([
    "paused_usage_limit",
    draft().toDraw,
  ]);
  expect(told).toEqual([
    { type: "usage_limit", videoId: row.videoId, kind: "storyboard", retryAt },
  ]);
  expect((await studioStatus(db())).jobs).toMatchObject([
    { kind: "storyboard", stepId: id, state: "paused", retryAt },
  ]);
  expect(await claim()).toBeUndefined();
  // The jobs that wait are the ones it needs: nothing to repair but the voice.
  expect(await pipeline.repair()).toMatchObject([{ started: ["voice"] }]);
  expect(await pipeline.repair()).toEqual([]);

  await reset();
  const again = [(await claim())!, (await claim())!];
  expect(again.map(sceneOf).toSorted()).toEqual(
    [one, two].map(sceneOf).toSorted(),
  );
  // No try was used up, and nothing of the pause is left.
  expect(again.map((j) => j.attempt)).toEqual([1, 1]);
  expect([(await at(id)).status, (await at(id)).failure]).toEqual([
    "running",
    null,
  ]);
  await complete(again[0]!, { drawing: drawing("a") });
  await complete(again[1]!, { drawing: drawing("b") });
  expect((await at(id)).status).toBe("waiting_owner");
  expect((await scenesOf(id)).map(ideaIn).filter(Boolean)).toHaveLength(2);
});

test("a drawing that ends while the other waits for the limit is kept (V12-80)", async () => {
  const { id, one, two } = await drawingNow();
  await fail(one, { reason: "usage_limit", retryAt: inAnHour() });
  expect(await complete(two, { drawing: drawing("b") })).toEqual({
    status: "completed",
    stepStatus: "paused_usage_limit",
  });
  expect((await at(id)).draft!.toDraw).toEqual([sceneOf(one)]);
  await reset();
  await complete((await claim())!, { drawing: drawing("a") });
  expect((await at(id)).status).toBe("waiting_owner");
  expect((await scenesOf(id)).map(ideaIn).filter(Boolean).toSorted()).toEqual([
    "a",
    "b",
  ]);
});

test("a drawing that waits for a limit is not lost, and stops with its storyboard (V12-80)", async () => {
  const { id, one, two } = await drawingNow();
  await complete(two, { drawing: drawing("b") });
  const retryAt = inAnHour();
  await fail(one, { reason: "usage_limit", retryAt });
  // Its job is lost: the repair pass sends it, for the same hour.
  await db().execute(
    sql`delete from pgboss.job where name = ${JOB_QUEUE} and state = 'created' and data ->> 'sceneId' is not null`,
  );
  const found = await pipeline.repair();
  expect(found.flatMap((r) => ("started" in r ? r.started : []))).toContain(
    "storyboard",
  );
  const { rows } = await db().execute<{ at: string }>(
    sql`select start_after as at from pgboss.job where name = ${JOB_QUEUE} and state = 'created' and data ->> 'sceneId' = ${sceneOf(one)}`,
  );
  expect(rows.map((r) => new Date(r.at).toISOString())).toEqual([retryAt]);
  await pipeline.cancel(id);
  const row = await at(id);
  expect([row.status, row.draft]).toEqual(["failed", null]);
  await reset();
  const next = await claim();
  expect(next?.kind).not.toBe("drawing");
});

test("a drawing that breaks is tried again alone, three times in all", async () => {
  const { id, one, two } = await drawingNow();
  await complete(two, { drawing: drawing("b") });
  let job = one;
  for (const attempt of [1, 2, 3]) {
    expect([job.kind, job.attempt, sceneOf(job)]).toEqual([
      "drawing",
      attempt,
      sceneOf(one),
    ]);
    await fail(job, { reason: "error" });
    if (attempt < 3) job = (await claim(NOW, 10_000))!;
  }
  expect((await at(id)).status).toBe("waiting_owner");
  expect((await scenesOf(id)).map(ideaIn).filter(Boolean)).toEqual(["b"]);
}, 30_000);

const silent = (id: string) =>
  db().execute(
    sql`update pgboss.job set heartbeat_on = now() - interval '1 hour' where id = ${id}`,
  );

test("a worker that stops loses its drawing only; after its last try, the scene planned instead", async () => {
  const { id, one, two } = await drawingNow();
  const beat = (j: StepClaimedJob) =>
    jobs.heartbeat(j.id, { phase: "drawing" }, j.attempt);
  await silent(one.id);
  let again = (await claim(NOW, 10_000))!;
  expect([again.id, again.attempt]).toEqual([one.id, 2]);
  expect([await beat(one), await beat(again), await beat(two)]).toEqual([
    false,
    true,
    true,
  ]);
  // What the lost attempt still says is ignored.
  expect(await complete(one, { drawing: drawing("late") })).toEqual({
    status: "ignored",
  });
  await complete(two, { drawing: drawing("b") });
  await silent(again.id);
  again = (await claim(NOW, 10_000))!;
  expect(again.attempt).toBe(3);
  await silent(again.id);
  await expect
    .poll(async () => (await at(id)).status, { timeout: 15_000 })
    .toBe("waiting_owner");
  expect((await scenesOf(id)).map(ideaIn).filter(Boolean)).toEqual(["b"]);
  expect(told).toMatchObject([{ type: "gate" }]);
  expect(await db().select().from(jobRun)).toEqual([]);
}, 60_000);

test("cancelling the storyboard stops all its drawings; a retry plans again", async () => {
  const id = await queued();
  await complete((await claim())!, draft());
  const one = (await claim())!;
  await pipeline.cancel(id);
  // The one at work is told to stop, and the one that waits never starts.
  expect(await jobs.heartbeat(one.id, undefined, one.attempt)).toBe(false);
  expect(await claim()).toBeUndefined();
  expect(await complete(one, { drawing: drawing("a") })).toEqual({
    status: "ignored",
  });
  const row = await at(id);
  expect([row.status, row.draft, row.output]).toEqual(["failed", null, null]);
  await pipeline.retry(id);
  const plan = (await claim())!;
  expect([plan.kind, plan.stepVersion]).toEqual(["storyboard", 2]);
});

test("with two drawings at work, a cancel stops both", async () => {
  const { id, one, two } = await drawingNow();
  await pipeline.cancel(id);
  for (const job of [one, two])
    expect(await jobs.heartbeat(job.id, undefined, job.attempt)).toBe(false);
});

test("a storyboard made again for another script stops the drawings of the one before", async () => {
  const { id, one, two } = await drawingNow();
  const { videoId } = await at(id);
  const [script] = await db()
    .select()
    .from(step)
    .where(and(eq(step.videoId, videoId), eq(step.kind, "script")));
  const output = structuredClone(script!.output) as {
    sections: { text: string }[];
  };
  output.sections.at(-1)!.text += " Now.";
  await pipeline.gate(script!.id, { action: "edit", output });
  for (const job of [one, two])
    expect(await jobs.heartbeat(job.id, undefined, job.attempt)).toBe(false);
  const boards = await db()
    .select()
    .from(step)
    .where(and(eq(step.videoId, videoId), eq(step.kind, "storyboard")))
    .orderBy(asc(step.version));
  expect(boards.map((s) => [s.status, s.draft])).toEqual([
    ["stale", null],
    ["running", null],
  ]);
  const next = (await claim())!;
  expect([next.kind, next.stepVersion]).toEqual(["storyboard", 2]);
});

test("a plan reported twice, or late, changes nothing", async () => {
  const { id, plan, one, two } = await drawingNow();
  const before = (await at(id)).draft;
  for (const attempt of [1, undefined]) {
    const body = { output: draft(), assetIds: [], attempt };
    expect(await jobs.complete(plan.id, body)).toEqual({ status: "ignored" });
    expect(
      await jobs.fail(plan.id, { reason: "error", detail: "x", attempt }),
    ).toEqual({ status: "ignored" });
  }
  await jobs.retriesExhausted({ stepId: id, stepVersion: 1 });
  expect((await at(id)).draft).toEqual(before);
  expect((await at(id)).status).toBe("running");
  // Its drawings are still known to be at work.
  expect(await db().select().from(jobRun)).toHaveLength(2);
  // So does a drawing reported twice.
  await complete(one, { drawing: drawing("a") });
  expect(await complete(one, { failed: "x" })).toEqual({ status: "ignored" });
  await complete(two, { drawing: drawing("b") });
  expect((await scenesOf(id)).map(ideaIn).filter(Boolean)).toHaveLength(2);
});

test("a plan whose drawings are all kept starts no job", async () => {
  const id = await queued();
  const { toDraw, ...output } = draft();
  for (const s of output.plan.scenes)
    if (toDraw.includes(s.id))
      s.props = {
        brief: (s.props as DrawingRequest).brief,
        instead: null,
        drawing: drawing("kept"),
      };
  await complete((await claim())!, output);
  expect((await at(id)).status).toBe("waiting_owner");
  expect(await claim()).toBeUndefined();
});

test("an older worker makes the storyboard of before, and never gets a drawing", async () => {
  const id = await queued();
  const job = (await claim(OLDER))!;
  expect(job.input).not.toHaveProperty("drawsApart");
  const { toDraw, ...output } = draft();
  for (const s of output.plan.scenes)
    if (toDraw.includes(s.id))
      s.props = {
        brief: (s.props as DrawingRequest).brief,
        instead: null,
        drawing: drawing("own"),
      };
  await complete(job, output);
  expect((await at(id)).status).toBe("waiting_owner");

  // A storyboard another worker planned: its drawings wait for one that takes them.
  await queued("Keys");
  await complete((await claim())!, draft());
  expect(await claim(OLDER)).toBeUndefined();
  expect(
    await jobs.claim({ waitMs: 0, pollMs: 1, worker: undefined }),
  ).toBeUndefined();
  expect((await claim())!.kind).toBe("drawing");
});

test("the repair pass sends a drawing whose job is lost, and that one only", async () => {
  const { id, one, two } = await drawingNow();
  expect(await pipeline.repair()).toMatchObject([{ started: ["voice"] }]);
  await db().execute(sql`delete from pgboss.job where id = ${one.id}`);
  expect(await pipeline.repair()).toMatchObject([{ started: ["storyboard"] }]);
  expect(await pipeline.repair()).toEqual([]);
  const again = (await claim())!;
  expect([again.kind, sceneOf(again)]).toEqual(["drawing", sceneOf(one)]);
  expect(await claim()).toBeUndefined();
  await complete(again, { drawing: drawing("a") });
  await complete(two, { drawing: drawing("b") });
  expect((await at(id)).status).toBe("waiting_owner");
});

test("the activity page shows one job, at work as long as a drawing is", async () => {
  const { id, one, two } = await drawingNow();
  for (const [j, agent] of [
    [one, "claude-cli"],
    [two, "codex-cli"],
  ] as const)
    await jobs.heartbeat(j.id, { phase: "drawing", agent }, j.attempt);
  const shown = async () =>
    (await studioStatus(db())).jobs.map((j) => [
      j.kind,
      j.stepId,
      j.state,
      j.phase,
      j.agent,
    ]);
  const row = (agent: string) => [
    ["storyboard", id, "running", "drawing", agent],
  ];
  expect(await shown()).toEqual(row("claude-cli"));
  // The first one's worker is silent: the other is still at work.
  await db()
    .update(jobRun)
    .set({ seenAt: new Date(0) })
    .where(eq(jobRun.jobId, one.id));
  expect(await shown()).toEqual(row("codex-cli"));
  await complete(two, { drawing: drawing("b") });
  expect(await shown()).toEqual([["storyboard", id, "queued", null, null]]);
});

test("an answer that does not fit is refused, and nothing is saved", async () => {
  const id = await queued();
  const job = (await claim())!;
  const { toDraw, ...output } = draft();
  await expect(
    complete(job, { ...output, toDraw: toDraw.slice(1) }),
  ).rejects.toThrow("toDraw");
  await expect(
    complete(job, {
      ...output,
      plan: { ...output.plan, language: "fr" },
      toDraw,
    }),
  ).rejects.toThrow("storyboard schema");
  expect((await at(id)).draft).toBeNull();
  await complete(job, { ...output, toDraw });
  const one = (await claim())!;
  await expect(complete(one, { drawing: { idea: "x" } })).rejects.toThrow(
    "drawing schema",
  );
  await expect(
    jobs.complete(one.id, { output: { failed: "x" }, assetIds: [id] }),
  ).rejects.toThrow("no assets");
  expect((await at(id)).draft!.toDraw).toEqual(toDraw);
  // The step's own events: one start, whatever its drawings did.
  const started = await db()
    .select()
    .from(event)
    .where(eq(event.type, "job_started"))
    .orderBy(desc(event.id));
  expect(started.filter((e) => e.stepKind === "storyboard").length).toBe(
    new Set(started.map((e) => e.videoId)).size,
  );
  const failed = await db().execute(
    sql`select 1 from pgboss.job where name = ${FAILED_QUEUE} and state <> 'completed'`,
  );
  expect(failed.rows).toEqual([]);
});
