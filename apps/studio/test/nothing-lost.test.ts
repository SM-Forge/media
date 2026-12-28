import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  STEP_KINDS,
  type ClaimedJob,
  type StepClaimedJob,
  type StepKind,
  type StepStatus,
  type StoryboardOutput,
} from "@media/schema";
import { and, asc, eq, sql } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { connect } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrate.js";
import {
  asset,
  channel,
  event,
  libraryItem,
  settings,
  step,
  video,
} from "../src/db/schema.js";
import { FAILED_QUEUE, JOB_QUEUE, JobQueue } from "../src/jobs/queue.js";
import { JobService, type Standstill } from "../src/jobs/service.js";
import type { PipelineEvent } from "../src/notify/notifications.js";
import { PipelineService } from "../src/pipeline/service.js";
import { keepSounds } from "../src/pipeline/sounds.js";
import { TrySoon } from "../src/pipeline/soon.js";
import { StandstillLog } from "../src/pipeline/standstill.js";
import type { Tx } from "../src/pipeline/steps.js";
import type { AssetService } from "../src/storage/assets.js";
import { VideoService } from "../src/videos/service.js";
import { thumbnailOutput, NEW_WORKER } from "./helpers/thumbnail.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import { placedSound } from "./helpers/sounds.js";

// V12-49 (TRD §6): a step and its job are saved together, so a Studio that
// stops at any point loses nothing and makes nothing twice; and the repair
// pass finds what an older Studio, or a lost job, left behind.

const fixture = (path: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../../worker/test/fixtures/${path}.json`, import.meta.url),
      "utf8",
    ),
  );
const brief = fixture("research/text-brief");
const script = fixture("script/en-script");

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let channelId: string;
/** The Studio that runs now; `restart` replaces it. */
let studio: Awaited<ReturnType<typeof start>>;
const db = () => fresh.database.db;

/** A Studio of its own: its connections, its queue, and what it told the owner. */
async function start() {
  const database = connect(fresh.url);
  // The connection of a Studio that stops ends in the middle of its transaction.
  database.pool.on("connect", (client) => client.on("error", () => undefined));
  const queue = new JobQueue(fresh.url, {
    heartbeatSeconds: 10,
    monitorIntervalSeconds: 1,
    expireInSeconds: 60,
    retryDelaySeconds: 1,
  });
  // The files of a step do not matter here: every upload is there.
  const assets = { verify: async () => undefined } as unknown as AssetService;
  const jobs = new JobService(database.db, queue, assets);
  const told: PipelineEvent[] = [];
  jobs.onEvent((e) => told.push(e));
  const stood: Standstill[] = [];
  jobs.onStandstill((s) => stood.push(s));
  const pipeline = new PipelineService(database.db, jobs);
  await jobs.start();
  return {
    queue,
    jobs,
    pipeline,
    videos: new VideoService(database.db, pipeline),
    told,
    stood,
    stop: async () => {
      await queue.stop();
      await database.close();
    },
  };
}

async function restart() {
  await studio.stop();
  studio = await start();
}

type Seam = {
  method: "send" | "complete" | "fail" | "cancel";
  when: "before" | "after";
};

/**
 * The Studio stops the next time it writes to the queue that way, before or
 * after the write: Postgres ends its connection, so nothing says "commit" or
 * "rollback". Answers whether it got there, inside a transaction.
 */
function stopAt({ method, when }: Seam): () => boolean {
  const { queue } = studio;
  const real = queue[method].bind(queue) as (...a: unknown[]) => Promise<never>;
  let stopped = false;
  const dying = async (...args: unknown[]) => {
    const last = args.at(-1) as Tx | { tx: Tx };
    const tx = "tx" in last ? last.tx : last;
    if (when === "after") await real(...args);
    stopped = true;
    await tx.execute(sql`SELECT pg_terminate_backend(pg_backend_pid())`);
    throw new Error("the connection outlived the stop");
  };
  Object.assign(queue, { [method]: dying });
  return () => stopped;
}

/** Runs `change` on a Studio that stops at `seam`, then starts the next one. */
async function interrupted(seam: Seam, change: () => Promise<unknown>) {
  const stopped = stopAt(seam);
  await expect(change()).rejects.toThrow();
  expect(stopped()).toBe(true);
  await restart();
}

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  channelId = await newChannel("nothing-lost");
  await db()
    .insert(asset)
    .values({
      id: spoken,
      kind: "voice_take",
      ttlClass: "14d",
      objectKey: "ttl-14d/nothing-lost/take",
      bytes: 10,
      sha256: "a".repeat(64),
      mime: "audio/wav",
    });
}, 60_000);
beforeEach(async () => {
  studio = await start();
});
afterEach(async () => {
  await studio.stop();
  await db().update(video).set({ status: "rejected" });
  await db().update(settings).set({ globalAuto: false });
  await db().execute(sql`DELETE FROM pgboss.job`);
});
afterAll(async () => {
  await fresh?.drop();
});

async function newChannel(slug: string, more: object = {}) {
  const [c] = await db()
    .insert(channel)
    .values({ ...channelInput(slug), ...more })
    .returning({ id: channel.id });
  return c!.id;
}

const create = async (title = "Git aliases") =>
  (
    await studio.videos.create({
      channelId,
      title,
      topic: { type: "text", text: "git aliases that save typing" },
    })
  ).id;

/** Every step of a video, as `kind@version:status`, in the order of the pipeline. */
const steps = async (videoId: string) =>
  (
    await db()
      .select()
      .from(step)
      .where(eq(step.videoId, videoId))
      .orderBy(asc(step.kind), asc(step.version))
  ).map((s) => `${s.kind}@${s.version}:${s.status}`);
const at = async (videoId: string, kind: StepKind, version = 1) =>
  (
    await db()
      .select()
      .from(step)
      .where(
        and(
          eq(step.videoId, videoId),
          eq(step.kind, kind),
          eq(step.version, version),
        ),
      )
  )[0]!;
const videoStatus = async (videoId: string) =>
  (await db().select().from(video).where(eq(video.id, videoId)))[0]!.status;

interface QueueRow extends Record<string, unknown> {
  id: string;
  name: string;
  state: string;
  data: { stepId: string; stepVersion: number };
  start_after: string;
}
/** The jobs of a step in the queue, finished ones too; without a step, all of them. */
const jobsOf = async (stepId?: string) =>
  (
    await db().execute<QueueRow>(
      sql`SELECT id, name, state::text, data, start_after FROM pgboss.job
          WHERE name IN (${JOB_QUEUE}, ${FAILED_QUEUE}) ORDER BY created_on, id`,
    )
  ).rows.filter((j) => !stepId || j.data.stepId === stepId);
const statesOf = async (stepId: string) =>
  (await jobsOf(stepId)).map((j) => j.state);

async function claim(): Promise<StepClaimedJob> {
  const job = await studio.jobs.claim({
    waitMs: 8_000,
    pollMs: 50,
    worker: NEW_WORKER,
  });
  expect(job).toBeDefined();
  return job as StepClaimedJob;
}

/** The file of every take: a preview is not made from one that is gone. */
const spoken = randomUUID();

/** What a worker answers for each step: the recorded outputs, and ids for its files. */
function resultFor(kind: ClaimedJob["kind"]) {
  const [a, b] = [randomUUID(), randomUUID()];
  switch (kind) {
    case "research":
      return { output: brief, assetIds: [] };
    case "script":
      return { output: script, assetIds: [] };
    case "storyboard": {
      const output = fixture("storyboard/plan") as StoryboardOutput;
      output.plan.channelId = channelId;
      return { output, assetIds: [] };
    }
    case "voice":
      return {
        output: {
          audioAssetId: spoken,
          durationMs: 42_106,
          integratedLufs: -14.3,
          longestGapMs: 357,
          words: [{ text: "Three", startMs: 10, endMs: 340, highlight: false }],
        },
        assetIds: [spoken],
      };
    case "preview":
      return {
        output: { storyboardStepVersion: 1, voiceStepVersion: 1 },
        assetIds: [],
      };
    case "thumbnail":
      return { output: thumbnailOutput(a, b), assetIds: [a, b] };
    case "final":
      return {
        output: {
          videoAssetId: a,
          durationMs: 42_176,
          integratedLufs: -14,
          truePeakDb: -1.4,
          broken: [],
        },
        assetIds: [a],
      };
    default:
      return {
        output: {
          coverTitle: "Stop typing git twice",
          posts: {
            instagram: { caption: "Three aliases. Comment GIT." },
            tiktok: { caption: "Comment GIT for the aliases" },
            youtube_shorts: null,
          },
          hashtags: ["#git", "#devtips", "#terminal"],
          ctaKeyword: "GIT",
          coverAssetId: a,
          zipAssetId: b,
        },
        assetIds: [a, b],
      };
  }
}
const complete = (job: StepClaimedJob) =>
  studio.jobs.complete(job.id, resultFor(job.kind));
const error = { reason: "error", detail: "the Studio did not answer" };
const limited = (retryAt: Date) => ({
  reason: "usage_limit",
  detail: "every agent is limited",
  retryAt: retryAt.toISOString(),
});
const inAnHour = () => new Date(Date.now() + 3_600_000);

/** A new video whose research waits for the owner. */
async function atGate() {
  const videoId = await create();
  await complete(await claim());
  return { videoId, research: await at(videoId, "research") };
}

describe("a Studio that stops loses nothing and makes nothing twice", () => {
  test("on auto, a stop at a point of every step: the video finishes, with one version of each", async () => {
    await db().update(settings).set({ globalAuto: true });
    const videoId = await create();
    const seams: Seam[] = [
      // The result is saved, the next step is not in the queue…
      { method: "send", when: "before" },
      // …it is, but nothing has committed…
      { method: "send", when: "after" },
      // …and the same around the end of the job itself.
      { method: "complete", when: "before" },
      { method: "complete", when: "after" },
    ];
    const kinds = [
      "research",
      "script",
      // Both follow the script; of the two, the queue gives this one first.
      "voice",
      "storyboard",
      "preview",
      "thumbnail",
      "final",
      "publish_pack",
    ] as const;
    /** What runs beside it. */
    const beside: Partial<Record<StepKind, StepKind>> = {
      voice: "storyboard",
      preview: "thumbnail",
      thumbnail: "final",
    };
    const made = new Set<StepKind>(["topic"]);
    const now = (...running: StepKind[]) =>
      STEP_KINDS.flatMap((kind) =>
        made.has(kind)
          ? `${kind}@1:approved`
          : running.includes(kind)
            ? `${kind}@1:running`
            : [],
      );
    // While the voice waits for its retry, the queue gives the storyboard.
    const held: StepClaimedJob[] = [];
    const claimOf = async (kind: StepKind) => {
      for (;;) {
        const at = held.findIndex((j) => j.kind === kind);
        if (at >= 0) return held.splice(at, 1)[0]!;
        held.push(await claim());
      }
    };
    for (const [i, kind] of kinds.entries()) {
      // The last step sends no job, nor does the thumbnail before the final.
      const last = kind === "publish_pack" || kind === "thumbnail";
      const seam = seams[last ? 3 : i % seams.length]!;
      const job = await claimOf(kind);
      expect(job).toMatchObject({ kind, stepVersion: 1, attempt: 1 });
      await interrupted(seam, () => complete(job));

      // All of it is undone: the step runs, with its job, and no next step.
      expect(await steps(videoId)).toEqual(
        now(kind, ...(beside[kind] ? [beside[kind]] : [])),
      );
      expect(await statesOf(job.stepId)).toEqual(["active"]);
      expect(await studio.pipeline.repair()).toEqual([]);

      // The worker got no answer, so it reports a failure, and the retry is taken.
      await studio.jobs.fail(job.id, error);
      const again = await claimOf(kind);
      expect(again).toMatchObject({ id: job.id, attempt: 2 });
      expect(await complete(again)).toEqual({
        status: "completed",
        stepStatus: "approved",
      });
      made.add(kind);
      expect(await statesOf(job.stepId)).toEqual(["completed"]);
    }
    expect(await steps(videoId)).toEqual(now());
    expect(await videoStatus(videoId)).toBe("done");
    const jobs = await jobsOf();
    expect(jobs.filter((j) => j.data.stepId)).toHaveLength(kinds.length);
    // V12-64: the final replaces the one optional job this older worker
    // never claimed, even across a rollback of the preview completion.
    expect(jobs.filter((j) => !j.data.stepId)).toMatchObject([
      { state: "cancelled", data: { picturesFor: videoId } },
    ]);
    expect(studio.told).toEqual([{ type: "done", videoId }]);
  }, 60_000);

  test.each(["before", "after"] as const)(
    "creating a video, %s its first job is sent: there is no half video",
    async (when) => {
      const title = `Half ${when}`;
      await interrupted({ method: "send", when }, () => create(title));
      const named = () =>
        db().select().from(video).where(eq(video.title, title));
      expect(await named()).toEqual([]);
      expect(await jobsOf()).toEqual([]);
      const videoId = await create(title);
      expect(await named()).toHaveLength(1);
      expect(await steps(videoId)).toEqual([
        "topic@1:approved",
        "research@1:running",
      ]);
      expect((await claim()).kind).toBe("research");
    },
  );

  test.each([
    ["approve", { action: "approve" }, ["script@1:running"], "approved"],
    [
      "edit",
      { action: "edit", output: brief },
      ["research@2:approved", "script@1:running"],
      "waiting_owner",
    ],
    [
      "regenerate",
      { action: "regenerate", comment: "Shorter." },
      ["research@2:running"],
      "waiting_owner",
    ],
  ] as const)(
    "the owner's %s: the gate stays open, and works the second time",
    async (_, action, next, first) => {
      const { videoId, research } = await atGate();
      for (const when of ["before", "after"] as const) {
        await interrupted({ method: "send", when }, () =>
          studio.pipeline.gate(research.id, action),
        );
        expect(await steps(videoId)).toEqual([
          "topic@1:approved",
          "research@1:waiting_owner",
        ]);
        expect(await jobsOf()).toHaveLength(1);
      }
      // Nor does the log say the owner did it.
      const log = await db()
        .select({ type: event.type })
        .from(event)
        .where(eq(event.videoId, videoId));
      expect(log.map((e) => e.type).sort()).toEqual([
        "gate_opened",
        "job_started",
        "video_created",
      ]);
      await studio.pipeline.gate(research.id, action);
      expect(await steps(videoId)).toEqual([
        "topic@1:approved",
        `research@1:${first}`,
        ...next,
      ]);
      expect(await jobsOf()).toHaveLength(2);
    },
  );

  test("the owner's retry of a failed step", async () => {
    const videoId = await create();
    const job = await claim();
    await studio.jobs.fail(job.id, { ...error, cause: "bad_input" });
    await interrupted({ method: "send", when: "after" }, () =>
      studio.pipeline.retry(job.stepId),
    );
    expect(await steps(videoId)).toEqual([
      "topic@1:approved",
      "research@1:failed",
    ]);
    await studio.pipeline.retry(job.stepId);
    expect((await claim()).stepVersion).toBe(2);
  });

  test("the owner's cancel: the job and the step stop together", async () => {
    const videoId = await create();
    const job = await claim();
    await interrupted({ method: "cancel", when: "after" }, () =>
      studio.pipeline.cancel(job.stepId),
    );
    expect((await at(videoId, "research")).status).toBe("running");
    expect(await studio.jobs.heartbeat(job.id)).toBe(true);
    await studio.pipeline.cancel(job.stepId);
    expect((await at(videoId, "research")).status).toBe("failed");
    expect(await studio.jobs.heartbeat(job.id)).toBe(false);
  });

  test.each([
    { method: "complete", when: "after" },
    { method: "send", when: "before" },
    { method: "send", when: "after" },
  ] as const)(
    "a usage limit, $when $method: paused with its job for later, or not at all",
    async (seam) => {
      await create();
      const job = await claim();
      const retryAt = inAnHour();
      await interrupted(seam, () => studio.jobs.fail(job.id, limited(retryAt)));
      expect(await statesOf(job.stepId)).toEqual(["active"]);
      await studio.jobs.fail(job.id, limited(retryAt));
      const [old, later] = await jobsOf(job.stepId);
      expect([old!.state, later!.state]).toEqual(["completed", "created"]);
      expect(new Date(later!.start_after)).toEqual(retryAt);
      expect(studio.told).toHaveLength(1);
      expect(await studio.pipeline.repair()).toEqual([]);
    },
  );

  test("a failed attempt: it is counted once, and tried again", async () => {
    const videoId = await create();
    const job = await claim();
    await interrupted({ method: "fail", when: "after" }, () =>
      studio.jobs.fail(job.id, error),
    );
    expect((await at(videoId, "research")).failure).toBeNull();
    await studio.jobs.fail(job.id, error);
    expect(await claim()).toMatchObject({ id: job.id, attempt: 2 });
  });

  test("a stop after the commit: the worker's second report is ignored, and nothing starts twice", async () => {
    await db().update(settings).set({ globalAuto: true });
    const videoId = await create();
    const job = await claim();
    await complete(job);
    await restart();
    expect(await complete(job)).toEqual({ status: "ignored" });
    expect(await studio.jobs.fail(job.id, error)).toEqual({
      status: "ignored",
    });
    expect(await steps(videoId)).toEqual([
      "topic@1:approved",
      "research@1:approved",
      "script@1:running",
    ]);
    expect(await jobsOf()).toHaveLength(2);
  });

  test("the owner is told nothing that was undone", async () => {
    await create();
    const job = await claim();
    const { told } = studio;
    await interrupted({ method: "complete", when: "after" }, () =>
      complete(job),
    );
    expect(told).toEqual([]);
    await complete(job);
    expect(studio.told).toMatchObject([{ type: "gate", kind: "research" }]);
  });
});

describe("a next step that cannot be built", () => {
  /** On auto: the voice is about to end, and the storyboard is in an old format. */
  async function oldStoryboard() {
    const videoId = await seed({
      research: "approved",
      script: "approved",
      storyboard: "approved",
      voice: "running",
    });
    await db()
      .update(step)
      .set({ output: { old: true } })
      .where(and(eq(step.videoId, videoId), eq(step.kind, "storyboard")));
    await studio.queue.send(
      { stepId: (await at(videoId, "voice")).id, stepVersion: 1 },
      "voice",
    );
    return videoId;
  }

  test("a worker's result is kept, and the repair pass says why the video stands still", async () => {
    await db().update(settings).set({ globalAuto: true });
    const videoId = await oldStoryboard();
    const job = await claim();
    expect(await complete(job)).toEqual({
      status: "completed",
      stepStatus: "approved",
    });
    expect(await statesOf(job.stepId)).toEqual(["completed"]);
    const other = await seed({ research: "running" });
    expect(await studio.pipeline.repair()).toEqual([
      {
        videoId,
        problem: expect.stringMatching(
          /^the preview cannot be made: the storyboard is .* Make the storyboard again first$/,
        ),
      },
      // One video that cannot move does not hold the others.
      { videoId: other, started: ["research"], done: false },
    ]);
  });

  test("any other error there keeps the result too, and the repair pass goes on from it", async () => {
    await db().update(settings).set({ globalAuto: true });
    const videoId = await create();
    const job = await claim();
    const send = studio.queue.send;
    const refuse = (error: Error) =>
      Object.assign(studio.queue, {
        send: async () => {
          throw error;
        },
      });
    refuse(Object.assign(new Error("params: a secret"), { code: "57014" }));
    expect(await complete(job)).toEqual({
      status: "completed",
      stepStatus: "approved",
    });
    // Only the start of the script is undone, and the log gets no values.
    expect(await steps(videoId)).toEqual([
      "topic@1:approved",
      "research@1:approved",
    ]);
    expect((await at(videoId, "research")).output).toEqual(brief);
    expect(await statesOf(job.stepId)).toEqual(["completed"]);
    expect(studio.stood).toEqual([{ videoId, problem: "57014" }]);
    refuse(new TypeError("a secret"));
    expect(await studio.pipeline.repair()).toEqual([
      { videoId, problem: "TypeError" },
    ]);
    Object.assign(studio.queue, { send });
    expect(await studio.pipeline.repair()).toEqual([
      { videoId, started: ["script"], done: false },
    ]);
    expect((await claim()).kind).toBe("script");
  });

  test("a next step that did not start is tried again within seconds", async () => {
    await db().update(settings).set({ globalAuto: true });
    const videoId = await create();
    const other = await create();
    const said: unknown[] = [];
    const soon = new TrySoon(
      (id) => studio.pipeline.repair(id),
      (found) => said.push(found),
      [10, 10],
    );
    studio.jobs.onStandstill((found) => soon.video(found.videoId));
    const send = studio.queue.send;
    let refused = 0;
    Object.assign(studio.queue, {
      send: async (...args: Parameters<typeof send>) => {
        refused += 1;
        if (refused <= 2)
          throw Object.assign(new Error("away"), { code: "57014" });
        return send.apply(studio.queue, args);
      },
    });
    const job = await claim();
    expect(await complete(job)).toMatchObject({ stepStatus: "approved" });
    await expect
      .poll(() => said, { timeout: 5_000 })
      .toEqual([
        { videoId, problem: "57014" },
        { videoId, started: ["script"], done: false },
      ]);
    expect((await at(videoId, "script")).status).toBe("running");
    expect((await at(other, "research")).status).toBe("running");
    await soon.stop();
  });

  test("a start that keeps failing is left to the repair pass, and a stop ends the attempts", async () => {
    const said: string[] = [];
    const still = { videoId: "a", problem: "57014" };
    let away = true;
    let tries = 0;
    const repair = async () => {
      tries += 1;
      if (away) throw new Error("away");
      return [still];
    };
    const soon = new TrySoon(repair, (f) => said.push(f.videoId), [1, 1, 1]);
    soon.video("a");
    soon.video("a");
    await expect.poll(() => tries).toBe(3);
    expect(said).toEqual([]);
    // It stood still again later: a new round, which now has a reason to say.
    away = false;
    await expect
      .poll(() => {
        soon.video("a");
        return said.length;
      })
      .toBeGreaterThanOrEqual(3);
    await soon.stop();
    const before = tries;
    soon.video("a");
    await new Promise((done) => setTimeout(done, 30));
    expect(tries).toBe(before);
  });

  test("a final is kept while another video adds the same new sound", async () => {
    await db().update(settings).set({ globalAuto: true });
    const preview = {
      storyboardStepVersion: 1,
      voiceStepVersion: 1,
      sounds: [placedSound("m1", ["cc0-shared"])],
    };
    const videoId = await seed(upTo("final", "running"));
    await db()
      .update(step)
      .set({ output: preview })
      .where(and(eq(step.videoId, videoId), eq(step.kind, "preview")));
    const { id } = await at(videoId, "final");
    await studio.queue.send({ stepId: id, stepVersion: 1 }, "final");
    const job = await claim();
    let done: Promise<unknown> | undefined;
    await db().transaction(async (tx) => {
      await keepSounds(
        tx,
        { id: videoId, channelId, title: "The other video" },
        { preview: { version: 1, output: preview } },
      );
      done = complete(job);
      await expect.poll(waiting, { timeout: 5_000 }).toBe(1);
    });
    expect(await done).toMatchObject({ stepStatus: "approved" });
    expect(studio.stood).toEqual([]);
    expect((await at(videoId, "publish_pack")).status).toBe("running");
    const kept = await db()
      .select()
      .from(libraryItem)
      .where(eq(libraryItem.key, "cc0-shared"));
    expect(kept).toHaveLength(1);
  });

  test("the log says a lasting problem once, and again when it changes or comes back", () => {
    const lines: unknown[] = [];
    const log = new StandstillLog((fields, msg) => lines.push([msg, fields]));
    const still = { videoId: "a", problem: "57014" };
    const said = "the video's next step did not start";
    log.stands(still);
    log.pass([still]);
    log.pass([still]);
    expect(lines).toEqual([[said, still]]);
    log.pass([{ ...still, problem: "TypeError" }]);
    expect(lines).toHaveLength(2);
    const repaired = {
      videoId: "a",
      started: ["script" as const],
      done: false,
    };
    log.pass([repaired]);
    expect(lines.at(-1)).toEqual(["video repaired", repaired]);
    log.pass([still]);
    expect(lines).toHaveLength(4);
  });
});

/** How many connections wait for a lock. */
const waiting = async () =>
  (
    await db().execute(
      sql`SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    )
  ).rows.length;

/** The outputs of approved steps, good enough to build the next one from. */
const outputs = (kind: StepKind) =>
  kind === "topic" ? {} : resultFor(kind).output;

/** A video whose steps are in these states, written directly: no job, as an older Studio could leave it. */
async function seed(
  states: Partial<Record<StepKind, StepStatus>>,
  inChannel = channelId,
): Promise<string> {
  const [v] = await db()
    .insert(video)
    .values({
      channelId: inChannel,
      title: "Left behind",
      topic: { type: "text", text: "git aliases" },
    })
    .returning({ id: video.id });
  for (const [kind, status] of Object.entries({
    topic: "approved",
    ...states,
  }) as [StepKind, StepStatus][])
    await db()
      .insert(step)
      .values({
        videoId: v!.id,
        kind,
        version: 1,
        status,
        output: ["approved", "stale", "waiting_owner"].includes(status)
          ? outputs(kind)
          : null,
      });
  return v!.id;
}

const upTo = (last: StepKind, status: StepStatus) => {
  const all: StepKind[] = [
    "research",
    "script",
    "storyboard",
    "voice",
    "preview",
    "final",
    "publish_pack",
  ];
  const before = all.slice(0, all.indexOf(last));
  return {
    ...Object.fromEntries(before.map((k) => [k, "approved" as const])),
    [last]: status,
  };
};

describe("the repair pass starts again what was left behind", () => {
  const setState = (stepId: string, state: string) =>
    db().execute(
      sql`UPDATE pgboss.job SET state = ${state}::pgboss.job_state, completed_on = now()
          WHERE data->>'stepId' = ${stepId}`,
    );

  test.each(["pending", "running"] as const)(
    "a %s step with no job at all",
    async (status) => {
      const videoId = await seed({ research: status });
      expect(await studio.pipeline.repair()).toEqual([
        { videoId, started: ["research"], done: false },
      ]);
      expect((await at(videoId, "research")).status).toBe("running");
      const job = await claim();
      expect(job).toMatchObject({ kind: "research", stepVersion: 1 });
      await complete(job);
      expect(await studio.pipeline.repair()).toEqual([]);
      expect(await jobsOf()).toHaveLength(1);
    },
  );

  test("a pending step is built from the steps approved now, once they all are", async () => {
    const videoId = await seed({ research: "approved", script: "pending" });
    const { id } = await at(videoId, "script");
    // The brief it was built from, and what the owner had asked for.
    const old = { brief: "an older one", comment: "Shorter." };
    await db().update(step).set({ input: old }).where(eq(step.id, id));
    const [newer] = await db()
      .insert(step)
      .values({
        videoId,
        kind: "research",
        version: 2,
        status: "waiting_owner",
        output: brief,
      })
      .returning();
    expect(await studio.pipeline.repair()).toEqual([]);
    expect((await at(videoId, "script")).status).toBe("pending");
    await studio.pipeline.gate(newer!.id, { action: "approve" });
    expect(await studio.pipeline.repair()).toEqual([
      { videoId, started: ["script"], done: false },
    ]);
    expect((await at(videoId, "script")).input).toMatchObject({
      brief,
      comment: "Shorter.",
    });
  });

  test.each(["completed", "cancelled", "failed"])(
    "a running step whose only job is %s",
    async (state) => {
      const videoId = await create();
      const { stepId } = await claim();
      await setState(stepId, state);
      expect(await studio.pipeline.repair()).toEqual([
        { videoId, started: ["research"], done: false },
      ]);
      expect(await statesOf(stepId)).toEqual([state, "created"]);
      expect(await claim()).toMatchObject({ stepId, attempt: 1 });
    },
  );

  test("a usage-limit pause whose job was never sent comes back at the reset", async () => {
    await create();
    const { id, stepId } = await claim();
    const retryAt = inAnHour();
    await studio.jobs.fail(id, limited(retryAt));
    await db().execute(sql`DELETE FROM pgboss.job WHERE state = 'created'`);
    expect(await studio.pipeline.repair()).toMatchObject([
      { started: ["research"] },
    ]);
    const [, later] = await jobsOf(stepId);
    expect(new Date(later!.start_after)).toEqual(retryAt);
    expect(await studio.pipeline.repair()).toEqual([]);
  });

  test("a pause that nothing explains comes back at once", async () => {
    const videoId = await seed({ research: "paused_usage_limit" });
    await studio.pipeline.repair();
    expect((await claim()).kind).toBe("research");
    expect((await at(videoId, "research")).status).toBe("running");
  });

  test("an approved step whose next one never started, or went stale", async () => {
    const missing = await seed({ research: "approved" });
    const stale = await seed({ research: "approved", script: "stale" });
    expect(await studio.pipeline.repair()).toEqual([
      { videoId: missing, started: ["script"], done: false },
      { videoId: stale, started: ["script"], done: false },
    ]);
    expect((await at(missing, "script")).status).toBe("running");
    expect((await at(stale, "script", 2)).status).toBe("running");
  });

  test("a video whose last step is approved is done, and the owner hears it once", async () => {
    const videoId = await seed(upTo("publish_pack", "approved"));
    expect(await studio.pipeline.repair()).toEqual([
      { videoId, started: [], done: true },
    ]);
    expect(await studio.pipeline.repair()).toEqual([]);
    expect(await videoStatus(videoId)).toBe("done");
    expect(studio.told).toEqual([{ type: "done", videoId }]);
  });

  test("two passes at the same time start nothing twice", async () => {
    const other = await start();
    try {
      const ids: string[] = [];
      for (let i = 0; i < 6; i += 1)
        ids.push(
          await seed(
            i % 2 ? { research: "running" } : { research: "approved" },
          ),
        );
      const did = await Promise.all([
        studio.pipeline.repair(),
        other.pipeline.repair(),
        studio.pipeline.repair(),
        other.pipeline.repair(),
      ]);
      expect(
        did
          .flat()
          .map((r) => r.videoId)
          .sort(),
      ).toEqual([...ids].sort());
      const jobs = await jobsOf();
      expect(new Set(jobs.map((j) => j.data.stepId)).size).toBe(ids.length);
      expect(jobs).toHaveLength(ids.length);
      for (const id of ids)
        expect(await steps(id)).toHaveLength(2 + (ids.indexOf(id) % 2 ? 0 : 1));
    } finally {
      await other.stop();
    }
  });
});

describe("the repair pass leaves what is healthy alone", () => {
  /** Each makes a video, or several, that is as it should be. */
  const healthy: Record<string, () => Promise<unknown>> = {
    "a job that waits": () => create(),
    "a job a worker has": async () => {
      await create();
      await claim();
    },
    "a gate that waits for the owner": atGate,
    "a pause with its job for later": async () => {
      await create();
      await studio.jobs.fail((await claim()).id, limited(inAnHour()));
    },
    "a job that waits for its retry": async () => {
      await create();
      const job = await claim();
      await studio.jobs.fail(job.id, error);
      expect(await statesOf(job.stepId)).toEqual(["retry"]);
    },
    "a step that failed": async () => {
      await create();
      await studio.jobs.fail((await claim()).id, {
        ...error,
        cause: "bad_input",
      });
    },
    "a step the owner cancelled": async () => {
      await create();
      await studio.pipeline.cancel((await claim()).stepId);
    },
    "a video the owner rejected": async () => {
      const { research } = await atGate();
      await studio.pipeline.gate(research.id, {
        action: "reject",
        reason: null,
      });
    },
    "a video that is done": async () => {
      const videoId = await seed(upTo("publish_pack", "approved"));
      await db()
        .update(video)
        .set({ status: "done" })
        .where(eq(video.id, videoId));
    },
    "later steps still approved while an earlier one is made again":
      async () => {
        const videoId = await seed({
          research: "waiting_owner",
          script: "approved",
        });
        const { id } = await at(videoId, "research");
        await studio.pipeline.gate(id, {
          action: "regenerate",
          comment: "Shorter.",
        });
      },
    "an archived channel": async () => {
      const id = await newChannel("archived", { archivedAt: new Date() });
      await seed({ research: "running" }, id);
      await seed({ research: "approved" }, id);
    },
    "the sample workspace": async () => {
      const id = await newChannel("sample", { sample: true });
      await seed({ research: "running" }, id);
      await seed({ research: "approved" }, id);
    },
  };
  /** Everything a repair could change. */
  const everything = async () => ({
    steps: await db().select().from(step).orderBy(asc(step.id)),
    videos: await db().select().from(video).orderBy(asc(video.id)),
    events: await db().select().from(event).orderBy(asc(event.id)),
    jobs: await jobsOf(),
  });

  test.each(Object.keys(healthy))("%s", async (name) => {
    await healthy[name]!();
    const before = await everything();
    const { told } = studio;
    const heard = told.length;
    expect(await studio.pipeline.repair()).toEqual([]);
    expect(await everything()).toEqual(before);
    expect(told).toHaveLength(heard);
  });

  test("a job that used up its retries, until the Studio has noted it", async () => {
    // The handler of the failed queue is not there yet, as when the Studio has just started.
    await studio.stop();
    const noted = JobQueue.prototype.onFailed;
    JobQueue.prototype.onFailed = async () => undefined;
    try {
      studio = await start();
      const videoId = await create();
      const { id, stepId } = await claim();
      await db().execute(
        sql`UPDATE pgboss.job SET retry_count = retry_limit WHERE id = ${id}`,
      );
      await studio.queue.fail(id, {});
      expect((await jobsOf(stepId)).map((j) => [j.name, j.state])).toEqual(
        expect.arrayContaining([
          [JOB_QUEUE, "failed"],
          [FAILED_QUEUE, "created"],
        ]),
      );
      expect(await studio.pipeline.repair()).toEqual([]);
      JobQueue.prototype.onFailed = noted;
      await restart();
      await expect
        .poll(async () => (await at(videoId, "research")).status, {
          timeout: 10_000,
        })
        .toBe("failed");
      expect(await studio.pipeline.repair()).toEqual([]);
    } finally {
      JobQueue.prototype.onFailed = noted;
    }
  });

  test("a video someone is changing right now", async () => {
    const videoId = await seed({ research: "running" });
    await db().transaction(async (tx) => {
      await tx
        .select({ id: video.id })
        .from(video)
        .where(eq(video.id, videoId))
        .for("update");
      expect(await studio.pipeline.repair()).toEqual([]);
    });
    expect(await studio.pipeline.repair()).toHaveLength(1);
  });
});

describe("one lock order: the video, then the step (never as in #245)", () => {
  type Change = (s: { id: string; videoId: string }, jobId: string) => unknown;
  const changes: Record<string, { from: StepStatus; change: Change }> = {
    claim: { from: "running", change: () => claim() },
    complete: {
      from: "running",
      change: (_, jobId) => studio.jobs.complete(jobId, resultFor("research")),
    },
    fail: { from: "running", change: (_, id) => studio.jobs.fail(id, error) },
    "a job that expired": {
      from: "running",
      change: ({ id }) =>
        studio.jobs.retriesExhausted({ stepId: id, stepVersion: 1 }),
    },
    start: { from: "pending", change: ({ id }) => studio.jobs.enqueueStep(id) },
    cancel: { from: "running", change: ({ id }) => studio.pipeline.cancel(id) },
    retry: { from: "failed", change: ({ id }) => studio.pipeline.retry(id) },
    approve: {
      from: "waiting_owner",
      change: ({ id }) => studio.pipeline.gate(id, { action: "approve" }),
    },
    "the voice": {
      from: "running",
      change: ({ videoId }) =>
        studio.pipeline.setVoice(videoId, { libraryVoice: "am_michael" }),
    },
  };

  test.each(Object.keys(changes))("%s", async (name) => {
    const { from, change } = changes[name]!;
    const kind = name === "the voice" ? "voice" : "research";
    const videoId = await seed(
      kind === "voice" ? upTo("voice", from) : { research: from },
    );
    const { id } = await at(videoId, kind);
    let jobId = "";
    if (from === "running")
      jobId = await studio.queue.send({ stepId: id, stepVersion: 1 }, kind);
    let done: Promise<unknown> | undefined;
    await db().transaction(async (tx) => {
      await tx
        .select({ id: video.id })
        .from(video)
        .where(eq(video.id, videoId))
        .for("update");
      done = Promise.resolve(change({ id, videoId }, jobId));
      await expect.poll(waiting, { timeout: 5_000 }).toBe(1);
      // It waits for the video and holds no step: whoever has the video can go on.
      await tx
        .select({ id: step.id })
        .from(step)
        .where(eq(step.videoId, videoId))
        .for("update", { noWait: true });
    });
    await done;
    expect((await at(videoId, kind)).status).not.toBe("pending");
  });
});
