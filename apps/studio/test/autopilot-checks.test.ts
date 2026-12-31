import {
  AUTOPILOT_MODE_LABELS,
  BrokenFilm,
  FILM_BREAKS,
  type AutopilotMode,
  type FilmFinding,
  type SourceCheck,
  type StepClaimedJob,
  type StepKind,
} from "@media/schema";
import { asc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { checksOf } from "../src/autopilot/checks.js";
import { Repairs } from "../src/autopilot/repairs.js";
import {
  startByItself,
  startedToday,
  type Refusal,
} from "../src/autopilot/start.js";
import { runMigrations } from "../src/db/migrate.js";
import {
  autopilot,
  autopilotChannel,
  autopilotDecision,
  autopilotStart,
  channel,
  event,
  settings,
  step,
  video,
} from "../src/db/schema.js";
import { buildServer, VideoService } from "../src/index.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import type { PipelineEvent } from "../src/notify/notifications.js";
import { PipelineService } from "../src/pipeline/service.js";
import { AssetService } from "../src/storage/assets.js";
import type { ObjectStore } from "../src/storage/object-store.js";
import { freshDatabase } from "./helpers/db.js";
import { ALL_AUTO, channelInput } from "./helpers/fixtures.js";
import { forgetJobs } from "./helpers/jobs.js";
import { agreeing, latest, playWorker } from "./helpers/player.js";
import { freshStore } from "./helpers/storage.js";
import { NEW_WORKER } from "./helpers/thumbnail.js";

// V14-7 (#402, FR-AP-3, FR-RD-4, ADR-M26): the checks that act. That a broken
// film is never sent is in `sending.test.ts`; how it is measured, in the
// worker's `broken-film.test.ts`.

const TOKEN = "checks-token";
let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let store: ObjectStore;
let queue: JobQueue;
let jobs: JobService;
let pipeline: PipelineService;
let videos: VideoService;
let repairs: Repairs;
let app: FastifyInstance;
let channelId: string;
let full: Refusal | null;
let asked: number;
let told: PipelineEvent[];
let due: string[];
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
  jobs = new JobService(db(), queue, assets);
  jobs.onEvent((e) => told.push(e));
  jobs.onRepairDue((id) => due.push(id));
  await jobs.start();
  pipeline = new PipelineService(db(), jobs);
  videos = new VideoService(db(), pipeline);
  repairs = new Repairs({
    db: db(),
    pipeline,
    room: async () => {
      asked += 1;
      return () => full;
    },
    tell: (e) => jobs.emit(e),
  });
  app = buildServer({
    db: db(),
    jobs,
    assets,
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
  [full, asked, told, due] = [null, 0, [], []];
  await forgetJobs(db());
  await db().delete(video);
  await db().delete(channel);
  for (const t of [autopilotDecision, autopilotStart, autopilot, settings])
    await db().delete(t);
  // Every step passes by itself: only a check holds anything back.
  const [c] = await db()
    .insert(channel)
    .values({ ...channelInput("checks"), defaultModes: ALL_AUTO })
    .returning();
  channelId = c!.id;
});

const inMode = (mode: AutopilotMode, on = true) =>
  db()
    .insert(autopilotChannel)
    .values({ channelId, on, mode })
    .onConflictDoUpdate({
      target: autopilotChannel.channelId,
      set: { on, mode },
    });
const made = {
  title: "Git",
  topic: { type: "text" as const, text: "git undo" },
};
async function byItself(mode: AutopilotMode): Promise<string> {
  await inMode(mode);
  const r = await startByItself(
    db(),
    { what: "video", channelId, ai: () => null },
    (may) => videos.makeByItself(may, made),
  );
  if (!r.started) throw new Error(r.why);
  await db().update(video).set({ modes: ALL_AUTO });
  return r.result.id;
}
const byHand = async () => (await videos.create({ channelId, ...made })).id;

async function claim(): Promise<StepClaimedJob | undefined> {
  const r = await app.inject({
    method: "POST",
    url: "/api/worker/jobs/claim",
    headers: { authorization: `Bearer ${TOKEN}` },
    payload: { worker: { ...NEW_WORKER, takesRedraw: true } },
  });
  return r.statusCode === 200 ? r.json().job : undefined;
}
/** The worker makes all there is to make; what the results say otherwise, by step. Answers what it made. */
async function work(
  over: Partial<Record<StepKind, object>> = {},
): Promise<StepClaimedJob[]> {
  const done: StepClaimedJob[] = [];
  for (;;) {
    const job = await claim();
    if (!job) return done;
    if (job.kind === ("pictures" as string)) {
      await jobs.complete(job.id, { output: {}, assetIds: [] });
      continue;
    }
    const kind = job.kind as StepKind;
    await player.finish(kind, job, over[kind]);
    done.push(job);
  }
}
const finding = (
  redo: FilmFinding["redo"],
  what = "“git undo” cannot be heard.",
): FilmFinding => ({
  check: "words",
  atMs: 200,
  what,
  ...(redo && { redo }),
});
const viewed = (...findings: FilmFinding[]) => ({
  final: { checks: { ran: ["words"], findings } },
});
const broken = (what: BrokenFilm = "black") => ({
  final: { broken: [{ what, atMs: 0 }] },
});
const its = async (id: string) => (await checksOf(db(), [id])).get(id);
const at = async (id: string, kind: StepKind = "final") => {
  const s = latest(await player.detail(id), kind);
  return `${s.version}:${s.status}`;
};
const status = async (id: string) => (await player.detail(id)).status;
const kinds = (list: readonly StepClaimedJob[]) => list.map((j) => j.kind);
const log = async () =>
  (
    await db()
      .select()
      .from(autopilotDecision)
      .orderBy(asc(autopilotDecision.id))
  ).filter((d) => d.kind !== "video_started");
const said = async () => (await log()).map((d) => d.kind);
const gate = (stepId: string, payload: object) =>
  app.inject({ method: "POST", url: `/api/steps/${stepId}/gate`, payload });
const final = async (id: string) => latest(await player.detail(id), "final");
const gates = () => told.filter((e) => e.type === "gate");

describe("a broken film", () => {
  test.each(BrokenFilm.options)(
    "%s: a video made by hand stops at its final, on auto too, and no yes gets past it",
    async (what) => {
      const id = await byHand();
      await work(broken(what));
      expect(await at(id)).toBe("1:waiting_owner");
      expect(gates()).toEqual([
        { type: "gate", videoId: id, kind: "final", why: FILM_BREAKS[what] },
      ]);
      const no = await gate((await final(id)).id, { action: "approve" });
      expect(no.statusCode).toBe(409);
      expect(no.json().error).toContain(FILM_BREAKS[what]);
      expect(no.json().error).toContain("Make the final again.");
      expect(await status(id)).toBe("in_progress");
      const plan = await app.inject({
        method: "PUT",
        url: `/api/calendar/${id}`,
        payload: { at: new Date(Date.now() + 86_400_000).toISOString() },
      });
      expect(plan.statusCode).toBeGreaterThanOrEqual(400);

      // The way out: the owner has it made again, drawn from the start.
      expect(
        (
          await gate((await final(id)).id, {
            action: "regenerate",
            comment: "",
          })
        ).statusCode,
      ).toBe(200);
      const [again] = await work();
      expect(again!.input).toMatchObject({ redraw: true });
      expect(await status(id)).toBe("done");
      // It is no video of the Autopilot, so it says nothing.
      expect(await log()).toEqual([]);
    },
  );

  test("a video made by hand with any other finding runs as before, whatever the channel's Autopilot", async () => {
    await inMode("full");
    const id = await byHand();
    const [research] = await work(viewed(finding("voice")));
    expect(research!.input).not.toHaveProperty("weighs");
    expect(await status(id)).toBe("done");
    expect(due).toEqual([]);
  });

  test("a worker that was asked to measure must say what came of it", async () => {
    await byHand();
    for (;;) {
      const job = (await claim())!;
      if (job.kind === ("pictures" as string))
        await jobs.complete(job.id, { output: {}, assetIds: [] });
      else if (job.kind !== "final")
        await player.finish(job.kind as StepKind, job);
      else {
        await expect(
          player.finish("final", job, { broken: undefined }),
        ).rejects.toThrow("was not measured");
        return;
      }
    }
  });
});

describe("a film nobody measured", () => {
  /** A worker from before the update has it already, without being told to measure. */
  async function madeBefore(id: string) {
    for (;;) {
      const job = (await claim())!;
      if (job.kind === ("pictures" as string)) {
        await jobs.complete(job.id, { output: {}, assetIds: [] });
        continue;
      }
      const kind = job.kind as StepKind;
      if (kind !== "final") {
        await player.finish(kind, job);
        continue;
      }
      const input = { ...(job.input as Record<string, unknown>) };
      delete input.measure;
      await db()
        .update(step)
        .set({ input })
        .where(eq(step.id, (await final(id)).id));
      await player.finish("final", { ...job, input } as StepClaimedJob, {
        broken: undefined,
      });
      return;
    }
  }

  test("does not go out by itself: the owner is asked, and can say yes", async () => {
    const id = await byItself("full");
    await madeBefore(id);
    expect(await at(id)).toBe("1:waiting_owner");
    expect(await its(id)).toEqual({
      state: "asked",
      step: "final",
      repairs: 0,
    });
    expect(gates()).toMatchObject([
      { why: "Nobody checked whether this film is broken." },
    ]);
    expect(await said()).toEqual(["film_unchecked"]);
    await gate((await final(id)).id, { action: "approve" });
    await work();
    expect(await status(id)).toBe("done");
    expect(
      (await log()).find((d) => d.kind === "video_made")!.details,
    ).toMatchObject({ unchecked: true });
  });

  test("by hand it goes on as before", async () => {
    const id = await byHand();
    await madeBefore(id);
    await work();
    expect(await status(id)).toBe("done");
  });
});

describe("one repair", () => {
  // What is made again: the step with the fault, and what uses its new version.
  test.each<[NonNullable<FilmFinding["redo"]>, StepKind[]]>([
    ["storyboard", ["storyboard", "final"]],
    ["voice", ["voice", "preview", "final"]],
    ["preview", ["preview", "final"]],
    ["final", ["final"]],
  ])("of the %s, right at the first try", async (redo, again) => {
    const id = await byItself("full");
    await work(viewed(finding(undefined, "Nothing moves."), finding(redo)));
    // It is not the owner's to decide, so they are not called.
    expect(await at(id)).toBe("1:waiting_owner");
    expect(gates()).toEqual([]);
    expect(due).toEqual([id]);
    expect(await its(id)).toEqual({
      state: "repair",
      step: "final",
      repairs: 0,
    });

    expect(await repairs.run()).toEqual([id]);
    expect(await its(id)).toEqual({ state: null, step: null, repairs: 1 });
    // Drawing needs no AI; anything else may, and is asked for.
    expect(asked).toBe(redo === "final" ? 0 : 1);
    const second = await work();
    expect(kinds(second)).toEqual(expect.arrayContaining(again));
    expect(kinds(second)).not.toContain("research");
    expect(kinds(second)).not.toContain("script");
    const comment = (second[0]!.input as { comment?: string | null }).comment;
    if (redo === "storyboard")
      expect(comment).toContain("Correct it: “git undo” cannot be heard.");
    else if (redo === "voice" || redo === "final")
      expect(comment ?? null).toBeNull();
    // Only a film asked for again is drawn from the start.
    expect(second.at(-1)!.kind).not.toBe("research");

    expect(await status(id)).toBe("done");
    expect(await said()).toEqual([
      "video_repaired",
      "video_made",
      "yes_needed",
    ]);
    expect((await log())[0]!.details).toMatchObject({
      steps: [redo],
      fault: "“git undo” cannot be heard.",
    });
    expect((await log())[1]!.details).toEqual({ title: "Git", repaired: true });
    expect((await startedToday(db(), new Date())).started).toBe(1);
    expect(await repairs.run()).toEqual([]);
  });

  test("the film with the fault cannot be approved while its repair is made", async () => {
    const id = await byItself("full");
    await work(viewed(finding("preview")));
    await repairs.run();
    expect(await at(id)).toBe("1:stale");
    expect(
      (await gate((await final(id)).id, { action: "approve" })).statusCode,
    ).toBe(409);
  });

  test.each<[AutopilotMode, "asked" | "left_out", string]>([
    ["show", "asked", "video_asked"],
    ["full", "left_out", "video_left_out"],
  ])(
    "%s, still a fault: %s, and never a second time",
    async (mode, state, kind) => {
      const id = await byItself(mode);
      await work(viewed(finding("preview")));
      expect(await repairs.run()).toEqual([id]);
      await work(viewed(finding("preview")));
      expect(await its(id)).toEqual({ state, step: "final", repairs: 1 });
      expect(await at(id)).toBe("2:waiting_owner");
      expect(gates()).toHaveLength(state === "asked" ? 1 : 0);
      expect(await said()).toEqual(["video_repaired", kind]);
      for (let i = 0; i < 3; i += 1) expect(await repairs.run()).toEqual([]);
      expect(await work()).toEqual([]);

      // The owner can still take it as it is, and it says so.
      expect(
        (await gate((await final(id)).id, { action: "approve" })).statusCode,
      ).toBe(200);
      await work();
      expect(await status(id)).toBe("done");
      // Made, and after that it waits for the one yes like any other.
      expect((await log()).at(-2)!.details).toMatchObject({ accepted: true });
      expect((await its(id))!.state).toBeNull();
    },
  );

  test.each<[AutopilotMode, "asked" | "left_out"]>([
    ["show", "asked"],
    ["full", "left_out"],
  ])(
    "%s, a repair that breaks something else: %s; broken, no yes gets past it",
    async (mode, state) => {
      const id = await byItself(mode);
      await work(viewed(finding("storyboard", "“X” is cut off.")));
      await repairs.run();
      await work(broken("missing_scene"));
      expect(await its(id)).toMatchObject({ state, repairs: 1 });
      expect((await log()).at(-1)!.details).toMatchObject({
        fault: FILM_BREAKS.missing_scene,
      });
      expect(await repairs.run()).toEqual([]);
      expect(
        (await gate((await final(id)).id, { action: "approve" })).statusCode,
      ).toBe(409);
    },
  );

  test.each<[StepKind, NonNullable<FilmFinding["redo"]>]>([
    ["storyboard", "storyboard"],
    ["voice", "voice"],
  ])(
    "a fault of the %s and a loud effect: both are repaired in the one repair",
    async (first, redo) => {
      const id = await byItself("full");
      const loud = "The effect “bell” is as loud as the voice.";
      await work(
        viewed(finding(redo, "“X” is cut off."), finding("preview", loud)),
      );
      expect(await repairs.run()).toEqual([id]);
      const second = await work();
      expect(kinds(second)[0]).toBe(first);
      const previews = second.filter((j) => j.kind === "preview");
      expect(previews).toHaveLength(1);
      const input = previews[0]!.input as {
        comment: string | null;
        before?: unknown;
      };
      expect(input.comment).toContain(`Correct it: ${loud}`);
      // The worker keeps the sounds of what did not change: none of these.
      expect(input.before).toBeUndefined();
      expect(JSON.stringify(second[0]!.input)).not.toContain(loud);
      expect(await status(id)).toBe("done");
      expect((await its(id))!.repairs).toBe(1);
      expect((await log())[0]!.details).toMatchObject({
        steps: [redo, "preview"],
      });
    },
  );

  test("what was repaired is not asked for again when the owner changes the storyboard later", async () => {
    const id = await byItself("show");
    await work(viewed(finding("storyboard"), finding("preview", "Too loud.")));
    await repairs.run();
    await work(viewed(finding("voice")));
    const board = latest(await player.detail(id), "storyboard");
    await gate(board.id, { action: "regenerate", comment: "Another." });
    const again = await work();
    const preview = again.find((j) => j.kind === "preview");
    expect(JSON.stringify(preview?.input ?? null)).not.toContain("Too loud.");
  });

  test.each(["final", "storyboard"] as const)(
    "left out, then the owner has the %s made again: still a fault, and they are asked",
    async (kind) => {
      const id = await byItself("full");
      await work(viewed(finding("preview")));
      await repairs.run();
      await work(viewed(finding("preview")));
      expect(await its(id)).toMatchObject({ state: "left_out" });
      expect(gates()).toEqual([]);
      const row = latest(await player.detail(id), kind);
      const r = await gate(row.id, { action: "regenerate", comment: "Again." });
      expect(r.statusCode, r.body).toBe(200);
      await work(viewed(finding("preview")));
      expect(await its(id)).toMatchObject({ state: "asked", repairs: 1 });
      expect(gates()).toHaveLength(1);
      const opened = await db()
        .select()
        .from(event)
        .where(eq(event.type, "gate_opened"));
      expect(opened.filter((e) => e.stepKind === "final")).toHaveLength(1);
    },
  );

  test("held back, then the owner wants to be asked: the repair is not made", async () => {
    const id = await byItself("full");
    await work(viewed(finding("preview")));
    full = { why: "limits" };
    expect(await repairs.run()).toEqual([]);
    expect((await its(id))!.state).toBe("repair");
    await inMode("ask");
    full = null;
    expect(await repairs.run()).toEqual([]);
    expect(await its(id)).toEqual({
      state: "asked",
      step: "final",
      repairs: 0,
    });
    expect(gates()).toHaveLength(1);
    expect(await said()).toEqual(["video_asked"]);
    expect(await work()).toEqual([]);
  });

  test("a broken film is drawn again from the start", async () => {
    const id = await byItself("full");
    await work(broken("black"));
    await repairs.run();
    const [again] = await work();
    expect(again).toMatchObject({ kind: "final", input: { redraw: true } });
    expect(await status(id)).toBe("done");
  });

  test("Ask me: nothing is repaired, the owner is asked", async () => {
    const id = await byItself("ask");
    await work(viewed(finding("voice")));
    expect(await its(id)).toEqual({
      state: "asked",
      step: "final",
      repairs: 0,
    });
    expect(gates()).toHaveLength(1);
    expect(await said()).toEqual(["video_asked"]);
    expect(await repairs.run()).toEqual([]);
  });

  const failures = async () => {
    const [row] = await db()
      .select()
      .from(autopilotChannel)
      .where(eq(autopilotChannel.channelId, channelId));
    return { failures: row!.failures, paused: row!.pausedAt !== null };
  };
  /** A video whose repair did not help. */
  async function stillFaulty(mode: AutopilotMode): Promise<string> {
    const id = await byItself(mode);
    await work(viewed(finding("preview")));
    await repairs.run();
    await work(viewed(finding("preview")));
    expect((await its(id))!.repairs).toBe(1);
    return id;
  }

  test("three left out in a row pause the channel, and the owner is told once", async () => {
    await db().insert(autopilot).values({ dailyMax: 3 });
    await stillFaulty("full");
    await stillFaulty("full");
    expect(await failures()).toEqual({ failures: 2, paused: false });
    const third = await byItself("full");
    await work(viewed(finding("preview")));
    // Not yet: its repair may help.
    expect(await failures()).toEqual({ failures: 2, paused: false });
    await repairs.run();
    await work(broken("black"));
    expect(await its(third)).toMatchObject({ state: "left_out" });
    expect(await failures()).toEqual({ failures: 3, paused: true });
    expect((await said()).slice(-2)).toEqual(["video_left_out", "paused"]);
    expect(told.filter((e) => e.type === "autopilot_paused")).toMatchObject([
      { failures: 3 },
    ]);
    await expect(byItself("full")).rejects.toThrow("paused");
  });

  test("asked, then approved: it counted, and ends the row like any finished video", async () => {
    await stillFaulty("full");
    const id = await stillFaulty("show");
    expect(await failures()).toEqual({ failures: 2, paused: false });
    await gate((await final(id)).id, { action: "approve" });
    await work();
    expect(await status(id)).toBe("done");
    expect(await failures()).toEqual({ failures: 0, paused: false });
  });

  test("a repair that helps ends the row too", async () => {
    await stillFaulty("full");
    await byItself("full");
    await work(viewed(finding("preview")));
    await repairs.run();
    await work();
    expect(await failures()).toEqual({ failures: 0, paused: false });
  });

  test("one video never counts twice, however often the owner has it made again", async () => {
    const id = await stillFaulty("show");
    for (const version of [3, 4]) {
      const r = await gate((await final(id)).id, {
        action: "regenerate",
        comment: "Again, please.",
      });
      expect(r.statusCode, r.body).toBe(200);
      await work(viewed(finding("preview")));
      expect(await at(id)).toBe(`${version}:waiting_owner`);
    }
    expect(await failures()).toEqual({ failures: 1, paused: false });
  });

  test("nor when a step of the repair failed, the owner tried again, and the fault is still there", async () => {
    const id = await byItself("full");
    await work(viewed(finding("preview")));
    await repairs.run();
    const job = (await claim())!;
    expect(job.kind).toBe("preview");
    const failure = { reason: "error" as const, detail: "ended with code 1" };
    // No new tries are left.
    await jobs.fail(job.id, { ...failure, cause: "bad_input" });
    const failed = latest(await player.detail(id), "preview");
    expect(failed.status).toBe("failed");
    expect(await failures()).toEqual({ failures: 1, paused: false });
    await pipeline.retry(failed.id);
    await work(viewed(finding("preview")));
    // They tried again, so they hear of it.
    expect(await its(id)).toMatchObject({ state: "asked", repairs: 1 });
    expect(await failures()).toEqual({ failures: 1, paused: false });
  });

  test("approved during the pause: the count goes to 0, the pause stays", async () => {
    await db().insert(autopilot).values({ dailyMax: 3 });
    await stillFaulty("full");
    await stillFaulty("full");
    const id = await stillFaulty("full");
    expect(await failures()).toEqual({ failures: 3, paused: true });
    await gate((await final(id)).id, { action: "approve" });
    await work();
    expect(await status(id)).toBe("done");
    expect(await failures()).toEqual({ failures: 0, paused: true });
  });

  test("not counted: a fault nobody repaired, sources that disagree, the owner's No", async () => {
    const faulty = await byItself("ask");
    await work(viewed(finding("voice")));
    await byItself("full");
    await work({ research: { sources: null } });
    expect(await failures()).toEqual({ failures: 0, paused: false });
    await gate((await final(faulty)).id, { action: "reject" });
    expect(await failures()).toEqual({ failures: 0, paused: false });
  });

  test("only a remark: the video goes on in every mode", async () => {
    for (const mode of Object.keys(AUTOPILOT_MODE_LABELS) as AutopilotMode[]) {
      await db().delete(autopilotStart);
      const id = await byItself(mode);
      await work(viewed(finding(undefined, "Nothing moves for 2.0 s.")));
      expect(await status(id), mode).toBe("done");
    }
  });
});

describe("a repair is held like anything the Autopilot begins (ADR-M25)", () => {
  const ready = async () => {
    const id = await byItself("full");
    await work(viewed(finding("voice")));
    return id;
  };
  const waits = async (id: string) => {
    expect(await repairs.run()).toEqual([]);
    expect(await its(id)).toMatchObject({ state: "repair", repairs: 0 });
    expect(await work()).toEqual([]);
  };
  const stop = async (stopped: boolean, of = "/api/autopilot") => {
    const now = (
      await app.inject({ method: "GET", url: "/api/autopilot" })
    ).json();
    const shown =
      of === "/api/autopilot"
        ? now.stop.at
        : now.channels.find((c: { channelId: string }) =>
            of.includes(c.channelId),
          ).stoppedAt;
    return app.inject({
      method: "PUT",
      url: `${of}/stop`,
      payload: { stopped, ...(!stopped && { shown }) },
    });
  };

  test("by a Stop of everything or of the channel, the pause and the AI limits; it goes on after them", async () => {
    const id = await ready();
    for (const of of [
      "/api/autopilot",
      `/api/channels/${channelId}/autopilot`,
    ]) {
      expect((await stop(true, of)).statusCode).toBe(200);
      await waits(id);
      expect((await stop(false, of)).statusCode).toBe(200);
    }
    const pause = (pausedAt: Date | null) =>
      db().update(autopilotChannel).set({ pausedAt });
    await pause(new Date());
    await waits(id);
    await pause(null);
    full = { why: "limits" };
    await waits(id);
    full = null;
    expect(await repairs.run()).toEqual([id]);
  });

  test("a Stop during the repair holds what follows, and nothing calls it the owner's own", async () => {
    const id = await ready();
    await repairs.run();
    await stop(true);
    expect(await claim()).toBeUndefined();
    const [v] = await db().select().from(video).where(eq(video.id, id));
    expect(v!.byHandAt).toBeNull();
    await stop(false);
    await work();
    expect(await status(id)).toBe("done");
  });

  test("switched off meanwhile, or a step that cannot be made again: the owner is asked", async () => {
    const off = await ready();
    await inMode("full", false);
    expect(await repairs.run()).toEqual([]);
    expect(await its(off)).toMatchObject({ state: "asked", repairs: 0 });
    expect(gates()).toHaveLength(1);
    const news = await db()
      .select()
      .from(event)
      .where(eq(event.videoId, off))
      .orderBy(asc(event.id));
    expect(news.at(-1)).toMatchObject({
      type: "gate_opened",
      stepKind: "final",
    });

    const old = await ready();
    await db()
      .update(step)
      .set({ output: { any: true } })
      .where(eq(step.kind, "script"));
    expect(await repairs.run()).toEqual([]);
    expect(await its(old)).toMatchObject({ state: "asked", repairs: 0 });
  });

  test("two passes at one moment make one repair", async () => {
    const id = await ready();
    const both = await Promise.all([repairs.run(), repairs.run(id)]);
    expect(both.flat()).toEqual([id]);
    expect(await at(id, "voice")).toBe("2:running");
  });

  test("the owner was faster: nothing is repaired", async () => {
    const id = await ready();
    await gate((await final(id)).id, { action: "approve" });
    expect(await its(id)).toMatchObject({ state: null, repairs: 0 });
    expect(await repairs.run()).toEqual([]);
  });

  test("rejected at its thumbnail: the final asks for nothing any more", async () => {
    const id = await ready();
    const cover = latest(await player.detail(id), "thumbnail");
    await db()
      .update(step)
      .set({ status: "waiting_owner" })
      .where(eq(step.id, cover.id));
    const no = await gate(cover.id, { action: "reject", reason: "No." });
    expect(no.statusCode, no.body).toBe(200);
    expect(await repairs.run()).toEqual([]);
    expect(gates()).toEqual([]);
    expect(await its(id)).toMatchObject({ state: null });
  });

  test("something else went wrong: it stays due, and is told", async () => {
    const id = await ready();
    const problems: string[] = [];
    const failing = new Repairs({
      db: db(),
      pipeline: {
        repairFault: async () => {
          throw new Error("the database is slow");
        },
      },
      room: async () => () => null,
      tell: () => undefined,
      problem: (_, why) => problems.push(why),
    });
    expect(await failing.run()).toEqual([]);
    expect(problems).toEqual(["Error"]);
    expect(await its(id)).toMatchObject({ state: "repair", repairs: 0 });
  });

  test("the database holds to one repair, and to a state with its step", async () => {
    await ready();
    for (const wrong of [
      { repairs: 2 },
      { checkState: "repair" as const, checkStep: null },
      { checkState: null, checkStep: "final" as const },
      { checkState: "other" as never, checkStep: "final" as const },
    ])
      await expect(
        db().update(autopilotStart).set(wrong),
        JSON.stringify(wrong),
      ).rejects.toThrow();
  });
});

describe("the sources (FR-AP-3)", () => {
  const says = (verdict: SourceCheck["verdict"]) => ({
    research: { sources: { ...agreeing, verdict } },
  });
  const modes = Object.keys(AUTOPILOT_MODE_LABELS) as AutopilotMode[];

  test.each(modes)(
    "%s: contradicting, unclear or not said, the owner decides before anything is written",
    async (mode) => {
      for (const over of [
        says("contradict"),
        says("unclear"),
        { research: { sources: null } },
        { research: { sources: undefined } },
      ]) {
        await db().delete(autopilotDecision);
        await db().delete(autopilotStart);
        told = [];
        const id = await byItself(mode);
        expect(kinds(await work(over))).toEqual(["research"]);
        expect(await at(id, "research")).toBe("1:waiting_owner");
        expect(await its(id)).toMatchObject({
          state: "asked",
          step: "research",
        });
        expect(gates()).toHaveLength(1);
        expect(await said()).toEqual(["sources_asked"]);
      }
    },
  );

  test("the owner says yes, and it goes on; the writer never reads the doubt", async () => {
    const id = await byItself("full");
    await work(says("contradict"));
    const research = latest(await player.detail(id), "research");
    await gate(research.id, { action: "approve" });
    const rest = await work();
    expect(rest[0]!.kind).toBe("script");
    expect(JSON.stringify(rest[0]!.input)).not.toContain("contradict");
    expect(await status(id)).toBe("done");
    expect((await its(id))!.state).toBeNull();
  });

  test.each(["agree", "one_source"] as const)(
    "%s: it goes on",
    async (verdict) => {
      const id = await byItself("full");
      await work(says(verdict));
      expect(await status(id)).toBe("done");
      // Its channel has no posting hours: it waits for the owner.
      expect(await said()).toEqual(["video_made", "yes_needed"]);
    },
  );

  test("agree, but not by two pages of the brief: the owner decides, also in Full auto", async () => {
    const [side] = agreeing.sides;
    for (const sides of [[], [side], [side, { ...side, says: "900" }]]) {
      await db().delete(autopilotStart);
      const id = await byItself("full");
      await work({ research: { sources: { ...agreeing, sides } } });
      expect(await its(id)).toMatchObject({ state: "asked", step: "research" });
    }
  });

  test("the numbers a script writes in letters: read for the Autopilot, by hand as before", async () => {
    const script = async () =>
      (await work()).find((j) => j.kind === "script")!.input;
    await byItself("full");
    expect(await script()).toMatchObject({ letters: true });
    await byHand();
    expect(await script()).not.toHaveProperty("letters");
  });

  test("an older worker is not asked for it, so the owner is", async () => {
    const id = await byItself("full");
    const job = (await jobs.claim({
      waitMs: 1_000,
      pollMs: 50,
      worker: { runtime: "linux-cpu" },
    })) as StepClaimedJob;
    expect(JSON.stringify(job.input)).not.toContain("weighs");
    await player.finish("research", job);
    expect(await its(id)).toMatchObject({ state: "asked", step: "research" });
  });
});
