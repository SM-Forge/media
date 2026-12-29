import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import {
  Calendar,
  STEP_KINDS,
  ThumbnailInput,
  VideoDetail,
  VideoList,
  type PublishPackInput,
  type PublishPackOutput,
  type StepClaimedJob,
  type StepKind,
  type StoryboardOutput,
  type ThumbnailAction,
  type ThumbnailIdea,
  type WorkerInfo,
} from "@media/schema";
import { and, asc, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { runMigrations } from "../src/db/migrate.js";
import {
  account,
  asset,
  channel,
  event,
  post as calendarPost,
  step,
  video,
} from "../src/db/schema.js";
import { ChannelDeletion } from "../src/channels/delete.js";
import { buildServer } from "../src/index.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { Notifications } from "../src/notify/notifications.js";
import { PipelineService } from "../src/pipeline/service.js";
import { AssetService } from "../src/storage/assets.js";
import type { ObjectStore } from "../src/storage/object-store.js";
import { SpaceService } from "../src/storage/space.js";
import { VideoService } from "../src/videos/service.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import {
  migrationsUpTo,
  oldVideos,
  oldAssets,
  oldChannels,
} from "./helpers/migrations.js";
import { forgetJobs } from "./helpers/jobs.js";
import { thumbnailIdea, thumbnailOutput } from "./helpers/thumbnail.js";

// V12-99 (FR-PL-1, FR-PL-3, FR-PL-6): the thumbnail step, played whole. The
// worker is played with the recorded outputs of the real jobs.

const fixture = (path: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../worker/test/fixtures/${path}.json`, import.meta.url),
      "utf8",
    ),
  );
const brief = fixture("research/text-brief") as { facts: { claim: string }[] };
const script = fixture("script/en-script");
const FACT = brief.facts[0]!.claim;

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let jobs: JobService;
let pipeline: PipelineService;
let videos: VideoService;
let assets: AssetService;
let notifications: Notifications;
let app: FastifyInstance;
let channelId: string;
let oldId: string;
let oldCover: string;
const sent: string[] = [];
const removed: string[] = [];
const db = () => fresh.database.db;

beforeAll(async () => {
  fresh = await freshDatabase();
  // V12-99: upgrade a populated 0029 database, as at rollout.
  const previous = migrationsUpTo(29);
  try {
    await runMigrations(fresh.database, previous);
  } finally {
    rmSync(previous, { recursive: true, force: true });
  }
  const [legacy] = await oldChannels(db(), channelInput("legacy"));
  const [finished] = await oldVideos(db(), {
    channelId: legacy!.id,
    title: "Before thumbnails",
    topic: { type: "text", text: "Git aliases" },
    status: "done",
  });
  oldId = finished!.id;
  oldCover = await file(oldId, "publish_pack");
  await db()
    .insert(step)
    .values({
      videoId: oldId,
      kind: "publish_pack",
      version: 1,
      status: "approved",
      output: packOutput(oldCover, await file(oldId, "publish_pack")),
    });
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url);
  const store = {
    size: async () => 10,
    remove: async (keys: string[]) => void removed.push(...keys),
  } as unknown as ObjectStore;
  assets = new AssetService(db(), store);
  jobs = new JobService(db(), queue, assets);
  notifications = new Notifications(
    db(),
    async (text) => {
      sent.push(text.split(":")[0]!);
      return true;
    },
    "https://studio.example",
    { warn: () => undefined },
  );
  jobs.onEvent(notifications.handle);
  await jobs.start();
  pipeline = new PipelineService(db(), jobs);
  videos = new VideoService(db(), pipeline, assets);
  app = buildServer({ db: db(), jobs, pipeline, videos } as never);
}, 60_000);

const PASS = {
  research: "auto",
  script: "auto",
  storyboard: "auto",
  voice: "auto",
  preview: "auto",
  final: "auto",
} as const;
beforeEach(async () => {
  await forgetJobs(db());
  const [c] = await db()
    .insert(channel)
    .values({
      ...channelInput(`c-${randomUUID().slice(0, 8)}`),
      defaultModes: PASS,
    })
    .returning();
  channelId = c!.id;
  sent.length = 0;
});
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

type FileKind = "thumbnail" | "thumbnail_jpeg" | "publish_pack" | "voice_take";
async function file(videoId: string, kind: FileKind = "voice_take") {
  const id = randomUUID();
  const ttlClass = kind === "thumbnail_jpeg" ? "keep" : "60d";
  await oldAssets(db(), {
    id,
    kind,
    ttlClass,
    videoId,
    objectKey: `${ttlClass === "keep" ? "keep" : "ttl-60d"}/c/${id}`,
    bytes: 10,
    sha256: "a".repeat(64),
    mime: "image/png",
    verifiedAt: new Date(),
    expiresAt: ttlClass === "keep" ? null : new Date(Date.now() + 60 * 864e5),
  });
  return id;
}

const plan = () => {
  const output = structuredClone(
    fixture("storyboard/plan"),
  ) as StoryboardOutput;
  output.plan.channelId = channelId;
  return output;
};

const NOW: WorkerInfo = {
  runtime: "macos-gpu",
  drawsApart: true,
  makesThumbnails: true,
  takesCover: true,
  measures: true,
};
const all = (videoId: string) =>
  db()
    .select()
    .from(step)
    .where(eq(step.videoId, videoId))
    .orderBy(asc(step.version));
const latest = async (videoId: string, kind: StepKind) =>
  (await all(videoId)).filter((s) => s.kind === kind).at(-1)!;
const at = async (videoId: string, kind: StepKind) => {
  const s = await latest(videoId, kind);
  return s && `${s.version}:${s.status}`;
};

const claim = (worker: WorkerInfo = NOW) =>
  jobs.claim({ waitMs: 0, pollMs: 5, worker, lane: "ai" });
async function jobOf(videoId: string, kind: StepKind) {
  const { id } = await latest(videoId, kind);
  for (;;) {
    const job = (await jobs.claim({
      waitMs: 2_000,
      pollMs: 10,
      worker: NOW,
    })) as StepClaimedJob | undefined;
    if (!job) throw new Error(`no job for the ${kind}`);
    if (job.stepId === id) return job;
    held.push(job);
  }
}
const held: StepClaimedJob[] = [];

/** The three options with files of their own, as the worker uploads them. */
async function options(videoId: string, over: Partial<ThumbnailIdea>[] = []) {
  const files = (kind: FileKind) =>
    Promise.all([0, 1, 2].map(() => file(videoId, kind)));
  const [png, jpeg] = [await files("thumbnail"), await files("thumbnail_jpeg")];
  return {
    output: thumbnailOutput(png, jpeg, over),
    assetIds: [...png, ...jpeg],
  };
}

function packOutput(
  coverAssetId: string,
  zipAssetId: string,
): PublishPackOutput {
  return {
    coverTitle: "Stop typing git twice",
    posts: {
      instagram: { caption: "Three aliases. Comment GIT." },
      tiktok: { caption: "Comment GIT for the aliases" },
      youtube_shorts: null,
    },
    hashtags: ["#git", "#devtips", "#terminal"],
    ctaKeyword: "GIT",
    coverAssetId,
    zipAssetId,
  };
}

async function answer(videoId: string, job: StepClaimedJob, over?: unknown) {
  const a = await file(videoId);
  const outputs: Partial<Record<string, unknown>> = {
    research: brief,
    script,
    storyboard: plan(),
    voice: {
      audioAssetId: a,
      durationMs: 42_106,
      integratedLufs: -14.3,
      longestGapMs: 357,
      words: [{ text: "Three", startMs: 10, endMs: 340, highlight: false }],
    },
    preview: { storyboardStepVersion: 1, voiceStepVersion: 1 },
    final: {
      videoAssetId: a,
      durationMs: 42_176,
      integratedLufs: -14,
      truePeakDb: -1.4,
      broken: [],
    },
    publish_pack: packOutput(a, a),
  };
  if (job.kind !== "thumbnail")
    return { output: over ?? outputs[job.kind], assetIds: [a] };
  const { task } = ThumbnailInput.parse(job.input);
  const made = await options(videoId);
  if (task.type !== "redraw") return over ? (over as typeof made) : made;
  const drawn = task.options.map((o, i) => ({
    ...made.output.options[i]!,
    ...o,
  }));
  return {
    output: {
      ...made.output,
      options: drawn,
      tip: task.tip,
      choice: task.choice,
    },
    assetIds: made.assetIds,
  };
}
async function work(videoId: string, kinds: StepKind[], over?: unknown) {
  for (const kind of kinds) {
    const { id } = await latest(videoId, kind);
    const i = held.findIndex((j) => j.stepId === id);
    const job = i < 0 ? await jobOf(videoId, kind) : held.splice(i, 1)[0]!;
    await jobs.complete(job.id, await answer(videoId, job, over));
  }
}

const create = async (title = "Emus") =>
  (
    await videos.create({
      channelId,
      title,
      topic: { type: "text", text: "git aliases that save typing" },
    })
  ).id;
const PLANNED: StepKind[] = ["research", "script", "storyboard"];
/** A video whose thumbnail waits; the rest has not been made. */
async function atThumbnail(over?: Partial<ThumbnailIdea>[]) {
  const id = await create();
  await work(id, PLANNED);
  await work(id, ["thumbnail"], over && (await options(id, over)));
  expect(await at(id, "thumbnail")).toBe("1:waiting_owner");
  return id;
}
/** Everything approved, and the pack waits. */
async function atPack() {
  const id = await atThumbnail();
  await pipeline.gate((await latest(id, "thumbnail")).id, {
    action: "approve",
  });
  await work(id, ["voice", "preview", "final", "publish_pack"]);
  expect(await at(id, "publish_pack")).toBe("1:waiting_owner");
  return id;
}
const post = (url: string, payload: object) =>
  app.inject({ method: "POST", url, payload });
/** The owner's action, on the latest version or another. */
async function act(
  videoId: string,
  action: ThumbnailAction,
  { status = 200, version }: { status?: number; version?: number } = {},
) {
  const rows = (await all(videoId)).filter((s) => s.kind === "thumbnail");
  const row = version ? rows[version - 1]! : rows.at(-1)!;
  const r = await post(`/api/steps/${row.id}/thumbnail`, action);
  expect(r.statusCode, r.body).toBe(status);
  return status === 200 ? VideoDetail.parse(r.json()) : undefined;
}
const get = async (url: string) => {
  const r = await app.inject({ method: "GET", url });
  expect(r.statusCode, r.body).toBe(200);
  return r.json();
};
const shown = async (videoId: string) =>
  VideoList.parse(await get("/api/videos")).find((v) => v.id === videoId)!
    .thumbnailAssetId;
const cover = async (videoId: string) =>
  ((await latest(videoId, "publish_pack"))?.input as PublishPackInput)?.cover;
const chosen = async (videoId: string) => {
  const { output } = (await latest(videoId, "thumbnail")) as {
    output: ReturnType<typeof thumbnailOutput>;
  };
  const { pngAssetId, jpegAssetId } = output.options[output.choice.option]!;
  return { pngAssetId, jpegAssetId };
};
const editBoard = async (
  videoId: string,
  change: (b: StoryboardOutput) => void,
) => {
  const output = plan();
  change(output);
  await pipeline.gate((await latest(videoId, "storyboard")).id, {
    action: "edit",
    output,
  });
};

describe("the step in the pipeline (FR-PL-1)", () => {
  test("it is made beside the preview, and only the pack waits for it; the pack takes the chosen image", async () => {
    const id = await create();
    await work(id, PLANNED);
    expect(await at(id, "thumbnail")).toBe("1:running");
    const input = ThumbnailInput.parse((await latest(id, "thumbnail")).input);
    expect(input).toMatchObject({ task: { type: "ideas" }, comment: null });
    expect(input.facts).toContain(FACT);
    await work(id, ["voice", "preview", "final"]);
    expect(await at(id, "final")).toBe("1:approved");
    expect(await latest(id, "publish_pack")).toBeUndefined();
    await work(id, ["thumbnail"]);
    expect(await shown(id)).toBeNull();
    await pipeline.gate((await latest(id, "thumbnail")).id, {
      action: "approve",
    });
    expect(await cover(id)).toEqual(await chosen(id));
    expect(await shown(id)).toBe((await chosen(id)).jpegAssetId);
    await work(id, ["publish_pack"]);
    await pipeline.gate((await latest(id, "publish_pack")).id, {
      action: "approve",
    });
    const detail = VideoDetail.parse(await get(`/api/videos/${id}`));
    expect(detail.status).toBe("done");
    expect(detail).not.toHaveProperty("noThumbnailStep");
    await db()
      .update(asset)
      .set({ kind: "final" })
      .where(
        eq(
          asset.id,
          (
            detail.steps.find((s) => s.kind === "final")!.output as {
              videoAssetId: string;
            }
          ).videoAssetId,
        ),
      );
    const range = "from=2026-01-01T00:00:00.000Z&to=2027-12-31T00:00:00.000Z";
    const image = (await chosen(id)).jpegAssetId;
    const calendar = async () =>
      Calendar.parse(await get(`/api/calendar?${range}`));
    expect((await calendar()).ready[0]).toMatchObject({
      videoId: id,
      thumbnailAssetId: image,
    });
    const planned = await app.inject({
      method: "PUT",
      url: `/api/videos/${id}/posts`,
      payload: {
        platforms: ["instagram"],
        plannedAt: new Date(Date.now() + 864e5).toISOString(),
      },
    });
    expect(planned.json()[0], planned.body).toMatchObject({
      thumbnailAssetId: image,
    });
    expect((await calendar()).posts[0]!.thumbnailAssetId).toBe(image);
  });

  test("a worker from before it gets neither the job nor a pack with a chosen cover", async () => {
    const old: WorkerInfo = { runtime: "macos-gpu", drawsApart: true };
    const id = await create();
    await work(id, [...PLANNED, "voice", "preview"]);
    expect(await claim(old)).toBeUndefined();
    await work(id, ["thumbnail", "final"]);
    await pipeline.gate((await latest(id, "thumbnail")).id, {
      action: "approve",
    });
    expect(await claim(old)).toBeUndefined();
    expect(await claim({ ...old, makesThumbnails: true })).toBeUndefined();
    expect((await claim())?.kind).toBe("publish_pack");
  });

  test("preview and thumbnail wait together: one message, whichever came first", async () => {
    for (const order of [
      ["preview", "thumbnail"],
      ["thumbnail", "preview"],
    ] as StepKind[][]) {
      sent.length = 0;
      const id = await create();
      await pipeline.setMode(id, "preview", "manual");
      await work(id, [...PLANNED, "voice", ...order]);
      await notifications.drain();
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain(
        order[0] === "preview" ? "Preview" : "Thumbnail",
      );
      const gates = await db()
        .select()
        .from(event)
        .where(and(eq(event.videoId, id), eq(event.type, "gate_opened")))
        .orderBy(asc(event.id));
      expect(gates.filter((e) => !e.readAt)).toHaveLength(1);
      expect(gates.at(-1)!.data.beside).toBe(order[0]);
    }
    // The owner was there since the first: the second speaks for both.
    sent.length = 0;
    const id = await create();
    await pipeline.setMode(id, "preview", "manual");
    await work(id, [...PLANNED, "voice", "preview"]);
    await pipeline.setMode(id, "final", "manual");
    await work(id, ["thumbnail"]);
    await notifications.drain();
    expect(sent[1]).toBe("⏸ Preview and thumbnail are waiting for you");
  });

  test("on auto the agent's choice stands, and a video for the night has that mode", async () => {
    const id = await create();
    await pipeline.setMode(id, "thumbnail", "auto");
    await work(id, [...PLANNED, "thumbnail"]);
    expect(await at(id, "thumbnail")).toBe("1:approved");
    const night = await videos.create({
      channelId,
      title: "Tonight",
      topic: { type: "text", text: "a quiet night" },
      startAt: new Date(Date.now() + 36e5).toISOString(),
    });
    const { modes } = await videos.get(night.id);
    expect(modes).toMatchObject({ thumbnail: "auto", final: "manual" });
    const started = await app.inject({
      method: "POST",
      url: `/api/videos/${night.id}/start`,
    });
    expect(started.statusCode).toBe(200);
    await work(night.id, [...PLANNED, "thumbnail"]);
    expect(await at(night.id, "thumbnail")).toBe("1:approved");
    expect((await latest(night.id, "thumbnail")).output).toMatchObject({
      choice: { option: 1, by: "agent" },
    });
    await act(night.id, { action: "choose", option: 2 });
    expect(await at(night.id, "thumbnail")).toBe("2:approved");
    expect((await latest(night.id, "thumbnail")).output).toMatchObject({
      choice: { option: 2, by: "owner" },
    });
  });

  test("it reads what the channel's last videos show when its job starts", async () => {
    const first = await atThumbnail();
    await act(first, { action: "choose", option: 2 });
    const second = await create("Second");
    await work(second, PLANNED);
    const { input } = await jobOf(second, "thumbnail");
    expect(ThumbnailInput.parse(input).recent).toEqual([
      { title: "Emus", layout: "two-halves", words: ["Option 3"] },
    ]);
  });

  test("an answer that names what the video does not have is refused", async () => {
    const id = await create();
    await work(id, PLANNED);
    const job = await jobOf(id, "thumbnail");
    for (const uses of [
      { facts: ["made up"], lines: [], scenes: [] },
      { facts: [], lines: ["never said"], scenes: [] },
      { facts: [], lines: [], scenes: ["nowhere"] },
    ])
      await expect(
        jobs.complete(job.id, await options(id, [{ uses }])),
      ).rejects.toThrow(/does not match the thumbnail schema/);
    const good = await options(id, [
      {
        uses: { facts: [FACT], lines: [], scenes: [plan().plan.scenes[0]!.id] },
      },
    ]);
    await jobs.complete(job.id, good);
    expect(await at(id, "thumbnail")).toBe("1:waiting_owner");
  });
});

describe("what the owner asks for (FR-PL-3)", () => {
  test("another choice makes the pack again, never the film; asked twice it changes nothing", async () => {
    const id = await atPack();
    const final = await latest(id, "final");
    await act(id, { action: "choose", option: 0 });
    expect(await at(id, "thumbnail")).toBe("2:approved");
    expect(await at(id, "publish_pack")).toBe("2:running");
    expect(await cover(id)).toEqual(await chosen(id));
    expect(await latest(id, "final")).toEqual(final);
    expect(await shown(id)).toBe((await chosen(id)).jpegAssetId);
    for (const version of [1, 2])
      await act(id, { action: "choose", option: 0 }, { version });
    expect(await at(id, "thumbnail")).toBe("2:approved");
    expect(await at(id, "publish_pack")).toBe("2:running");
  });

  test("the choice of an older version stops what is being made, and an expired one is refused", async () => {
    const id = await atThumbnail();
    await act(id, {
      action: "others",
      comment: "Less of a joke",
      variantsOf: null,
    });
    const job = await jobOf(id, "thumbnail");
    await act(id, { action: "choose", option: 0 }, { version: 1 });
    expect(await at(id, "thumbnail")).toBe("3:approved");
    expect(await jobs.heartbeat(job.id)).toBe(false);
    expect((await latest(id, "thumbnail")).input).toEqual(
      (await all(id)).find((s) => s.kind === "thumbnail")!.input,
    );
    const { output } = await latest(id, "thumbnail");
    const { pngAssetId } = (output as ReturnType<typeof thumbnailOutput>)
      .options[1]!;
    await db().delete(asset).where(eq(asset.id, pngAssetId));
    await act(id, { action: "choose", option: 1 }, { status: 409 });
  });

  test("words: drawn again with no agent, approved ahead or not; a retry draws them too", async () => {
    const id = await atPack();
    await act(id, {
      action: "words",
      option: 0,
      words: ["Two guns"],
      approve: true,
    });
    const job = await jobOf(id, "thumbnail");
    const { task, comment } = ThumbnailInput.parse(job.input);
    expect(comment).toBeNull();
    expect(task).toMatchObject({
      type: "redraw",
      choice: { option: 0, by: "owner" },
      options: [
        { words: ["Two guns"], firstWords: ["Option 1"] },
        { words: ["Option 2"], firstWords: null },
        { words: ["Option 3"], firstWords: null },
      ],
    });
    // Only the images may be new.
    const other = await answer(id, job);
    const wrong = structuredClone(other) as Awaited<ReturnType<typeof options>>;
    wrong.output.options[1]!.words = ["Mine"];
    await expect(jobs.complete(job.id, wrong)).rejects.toThrow(
      /does not match/,
    );
    await pipeline.cancel((await latest(id, "thumbnail")).id);
    await pipeline.retry((await latest(id, "thumbnail")).id);
    expect((await latest(id, "thumbnail")).input).toMatchObject({ task });
    await work(id, ["thumbnail"]);
    expect(await at(id, "thumbnail")).toBe("3:approved");
    expect(await at(id, "publish_pack")).toBe("2:running");
    expect(await cover(id)).toEqual(await chosen(id));

    // The agent's own words again: nothing of the owner is left in it.
    await act(id, {
      action: "words",
      option: 0,
      words: ["Option 1"],
      approve: false,
    });
    await work(id, ["thumbnail"]);
    expect(await at(id, "thumbnail")).toBe("4:waiting_owner");
    expect((await latest(id, "thumbnail")).output).toMatchObject({
      options: [{ words: ["Option 1"], firstWords: null }, {}, {}],
    });
    const same = {
      action: "words" as const,
      option: 0,
      words: ["Option 1"],
    };
    await act(id, { ...same, approve: false }, { status: 422 });
    await act(id, { ...same, approve: true });
    expect(await at(id, "thumbnail")).toBe("5:approved");
  });

  test("drawn again while every agent is limited, and beside another thumbnail of the channel", async () => {
    const id = await atThumbnail();
    const other = await create("Other");
    await work(other, PLANNED);
    const job = await jobOf(other, "thumbnail");
    await act(id, {
      action: "words",
      option: 1,
      words: ["New"],
      approve: true,
    });
    expect(await jobOf(id, "thumbnail")).toBeDefined();
    await forgetJobs(db());
    await db()
      .update(step)
      .set({ status: "failed" })
      .where(eq(step.id, job.stepId));
    await pipeline.retry(job.stepId);
    const again = await jobOf(other, "thumbnail");
    await jobs.fail(again.id, {
      reason: "usage_limit",
      detail: "both",
      retryAt: new Date(Date.now() + 36e5).toISOString(),
    });
    expect(await at(other, "thumbnail")).toBe("2:paused_usage_limit");
    await pipeline.cancel((await latest(id, "thumbnail")).id);
    await pipeline.retry((await latest(id, "thumbnail")).id);
    const drawn = await claim();
    expect(drawn && "stepId" in drawn && drawn.stepId).toBe(
      (await latest(id, "thumbnail")).id,
    );
    // It says nothing about the agents: they still wait.
    const third = await create("Third");
    expect(await at(third, "research")).toBe("1:running");
    expect(await claim()).toBeUndefined();
  });

  test("others: new ideas or variants, with the comment; a retry asks for the same", async () => {
    const id = await atThumbnail();
    await act(id, {
      action: "others",
      comment: "Closer to the bird",
      variantsOf: 2,
    });
    const row = await latest(id, "thumbnail");
    expect(row.comment).toBe("Closer to the bird");
    const input = ThumbnailInput.parse(row.input);
    expect(input.task).toEqual({
      type: "variants",
      of: thumbnailIdea({ layout: "two-halves", words: ["Option 3"] }),
    });
    expect(input.comment).toContain("Closer to the bird");
    expect(input.comment).not.toContain("AssetId");
    await pipeline.cancel(row.id);
    await pipeline.retry(row.id);
    const again = await latest(id, "thumbnail");
    expect(again).toMatchObject({
      version: 3,
      input: { task: input.task, comment: input.comment },
    });
    await work(id, ["thumbnail"]);
    await act(id, {
      action: "others",
      comment: "Something else",
      variantsOf: null,
    });
    expect((await latest(id, "thumbnail")).input).toMatchObject({
      task: { type: "ideas" },
    });
  });

  test("after a failure a plain title card lets the video go on; options can still be asked for", async () => {
    const id = await create();
    await work(id, [...PLANNED, "voice", "preview", "final"]);
    await act(id, { action: "title_card" }, { status: 409 });
    await pipeline.cancel((await latest(id, "thumbnail")).id);
    await act(id, { action: "choose", option: 0 }, { status: 409 });
    await act(id, { action: "title_card" });
    expect(await at(id, "thumbnail")).toBe("2:approved");
    expect(await at(id, "publish_pack")).toBe("1:running");
    expect((await latest(id, "publish_pack")).input).not.toHaveProperty(
      "cover",
    );
    expect(await shown(id)).toBeNull();
    // A pack with no cover is one that an older worker makes too.
    expect((await claim({ runtime: "macos-gpu" }))?.kind).toBe("publish_pack");
    await act(
      id,
      { action: "others", comment: "Try again", variantsOf: 1 },
      { status: 409 },
    );
    await act(id, { action: "others", comment: "Try again", variantsOf: null });
    expect(await at(id, "thumbnail")).toBe("3:running");
  });

  test("what does not apply is refused: another step, a wrong body, an older version, an edit", async () => {
    const id = await atThumbnail();
    const url = async (kind: StepKind) =>
      `/api/steps/${(await latest(id, kind)).id}`;
    const choose = { action: "choose", option: 0 };
    expect(
      (await post(`${await url("script")}/thumbnail`, choose)).statusCode,
    ).toBe(422);
    expect(
      (
        await post(`${await url("thumbnail")}/thumbnail`, {
          ...choose,
          option: 3,
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await post(`${await url("thumbnail")}/gate`, {
          action: "edit",
          output: {},
        })
      ).statusCode,
    ).toBe(422);
    await act(id, { action: "choose", option: 0 });
    await act(
      id,
      { action: "words", option: 0, words: ["a"], approve: true },
      { status: 409, version: 1 },
    );
  });

  test("a stop leaves the pictures drawn ahead of the film alone", async () => {
    const id = await create();
    await work(id, [...PLANNED, "voice"]);
    const held = async () =>
      (
        await db().execute(
          sql`select 1 from pgboss.job where name = 'media-jobs' and state = 'created' and data ->> 'picturesFor' = ${id}`,
        )
      ).rows.length;
    expect(await held()).toBe(1);
    await pipeline.cancel((await latest(id, "thumbnail")).id);
    expect(await held()).toBe(1);
  });

  test("a restart finds a thumbnail whose job is lost, and its task", async () => {
    const id = await atThumbnail();
    await act(id, {
      action: "words",
      option: 1,
      words: ["New"],
      approve: true,
    });
    await forgetJobs(db());
    await pipeline.repair(id);
    await work(id, ["thumbnail"]);
    expect(await at(id, "thumbnail")).toBe("2:approved");
    await db()
      .insert(step)
      .values({
        videoId: id,
        kind: "thumbnail",
        version: 3,
        input: (await latest(id, "thumbnail")).input as object,
      });
    await pipeline.repair(id);
    expect(await at(id, "thumbnail")).toBe("3:running");
    expect((await latest(id, "thumbnail")).input).toMatchObject({
      task: { type: "redraw" },
    });
  });
});

describe("a finished video that is not posted yet", () => {
  async function finished() {
    const id = await atPack();
    await pipeline.gate((await latest(id, "publish_pack")).id, {
      action: "approve",
    });
    await notifications.drain();
    sent.length = 0;
    return id;
  }
  const status = async (id: string) => (await videos.get(id)).status;
  const pack = async (id: string) =>
    (await latest(id, "publish_pack")).output as PublishPackOutput;
  /** As the worker does: the texts it was given, and new files. */
  async function newCover(id: string) {
    const { kept } = (await latest(id, "publish_pack"))
      .input as PublishPackInput;
    const before = (await all(id)).find((s) => s.kind === "publish_pack")!
      .output as PublishPackOutput;
    const { coverTitle, posts, hashtags } = before;
    expect(kept).toEqual({
      approved: true,
      texts: { coverTitle, posts, hashtags },
    });
    const f = await file(id, "publish_pack");
    await jobs.complete((await jobOf(id, "publish_pack")).id, {
      output: { ...before, coverAssetId: f, zipAssetId: f },
      assetIds: [f],
    });
    const now = await pack(id);
    expect(now).toEqual({ ...before, coverAssetId: f, zipAssetId: f });
  }

  test("another choice, also of an older version: only the image and the zip are new, with no new yes", async () => {
    const id = await finished();
    const film = await latest(id, "final");
    const at1 = new Date(Date.now() + 864e5);
    await db()
      .insert(calendarPost)
      .values({ videoId: id, platform: "instagram", plannedAt: at1 });
    await act(id, { action: "choose", option: 0 });
    expect(await status(id)).toBe("done");
    expect(await cover(id)).toEqual(await chosen(id));
    expect(await shown(id)).toBe((await chosen(id)).jpegAssetId);
    await newCover(id);
    expect(await at(id, "publish_pack")).toBe("2:approved");
    await act(id, { action: "choose", option: 2 }, { version: 1 });
    // Before the pack of the choice before is there: the texts still stay.
    await act(id, { action: "choose", option: 1 }, { version: 1 });
    expect(await at(id, "publish_pack")).toBe("4:running");
    await newCover(id);
    expect(await at(id, "thumbnail")).toBe("4:approved");
    expect(await status(id)).toBe("done");
    expect(await latest(id, "final")).toEqual(film);
    const posts = await db()
      .select()
      .from(calendarPost)
      .where(eq(calendarPost.videoId, id));
    expect(posts).toMatchObject([{ plannedAt: at1, postedAt: null }]);
    await notifications.drain();
    expect(sent).toEqual([]);
    const done = await db()
      .select()
      .from(event)
      .where(and(eq(event.videoId, id), eq(event.type, "video_done")));
    expect(done).toHaveLength(1);
  });

  test("words and others: a video made on auto still waits for the owner's choice, with the cover it had", async () => {
    const id = await finished();
    await db()
      .update(video)
      .set({ modes: { thumbnail: "auto" } })
      .where(eq(video.id, id));
    const before = await shown(id);
    await act(id, {
      action: "words",
      option: 0,
      words: ["Two guns"],
      approve: true,
    });
    expect((await get("/api/status")).jobs).toContainEqual(
      expect.objectContaining({ kind: "thumbnail", videoId: id }),
    );
    await work(id, ["thumbnail"]);
    expect(await at(id, "thumbnail")).toBe("2:approved");
    await newCover(id);
    const drawn = await shown(id);
    expect(drawn).not.toBe(before);
    await act(id, { action: "others", comment: "Wilder", variantsOf: null });
    await work(id, ["thumbnail"]);
    expect(await at(id, "thumbnail")).toBe("3:waiting_owner");
    expect(await shown(id)).toBe(drawn);
    expect(await at(id, "publish_pack")).toBe("2:approved");
    const { id: stepId } = await latest(id, "thumbnail");
    await expect(
      pipeline.gate(stepId, { action: "reject", reason: "no" }),
    ).rejects.toThrow("the video is done");
    await pipeline.gate(stepId, { action: "approve" });
    await newCover(id);
    expect(await status(id)).toBe("done");
  });

  test("a job that was lost, stopped or failed can go on; the film and the old pack stay", async () => {
    const id = await finished();
    await act(id, { action: "choose", option: 0 });
    await forgetJobs(db());
    await pipeline.repair(id);
    const row = await latest(id, "publish_pack");
    await expect(
      pipeline.gate(row.id, { action: "reject", reason: "no" }),
    ).rejects.toThrow("the video is done");
    await expect(
      new SpaceService(db(), assets).free([id], true),
    ).rejects.toThrow("still being made");
    await pipeline.cancel(row.id);
    expect(await status(id)).toBe("done");
    await pipeline.retry(row.id);
    await newCover(id);
    expect(await at(id, "publish_pack")).toBe("3:approved");
    // Its pack could not be started then: the next look does it.
    await db()
      .update(step)
      .set({ status: "stale", keepable: true, input: {} })
      .where(eq(step.id, (await latest(id, "publish_pack")).id));
    await pipeline.repair(id);
    expect(await at(id, "publish_pack")).toBe("4:running");
    // Its input cannot be read, so an agent writes, and that waits for a yes.
    expect((await latest(id, "publish_pack")).input).not.toHaveProperty("kept");
    await work(id, ["publish_pack"]);
    expect(await at(id, "publish_pack")).toBe("4:waiting_owner");
    const { id: packId } = await latest(id, "publish_pack");
    await expect(
      pipeline.gate(packId, { action: "reject", reason: "no" }),
    ).rejects.toThrow("the video is done");
    await pipeline.gate(packId, { action: "approve" });
    expect(await status(id)).toBe("done");
  });

  test("posted, on its way, discarded or of an archived channel: refused, and other steps too", async () => {
    const id = await finished();
    const choose = { action: "choose" as const, option: 0 };
    await expect(
      pipeline.gate((await latest(id, "publish_pack")).id, {
        action: "regenerate",
        comment: "again",
      }),
    ).rejects.toThrow("the video is done");
    await expect(
      pipeline.gate((await latest(id, "final")).id, {
        action: "regenerate",
        comment: "",
      }),
    ).rejects.toThrow("the video is done");
    await db().insert(calendarPost).values({
      videoId: id,
      platform: "instagram",
      plannedAt: new Date(),
      postedAt: new Date(),
    });
    const url = `/api/steps/${(await latest(id, "thumbnail")).id}/thumbnail`;
    for (const body of [
      choose,
      { action: "words", option: 0, words: ["x"], approve: true },
      { action: "others", comment: "x", variantsOf: null },
    ]) {
      const r = await post(url, body);
      expect(r.statusCode).toBe(409);
      expect(r.body).toContain("already posted on Instagram");
    }
    await db()
      .update(calendarPost)
      .set({ postedAt: null, state: "sending" })
      .where(eq(calendarPost.videoId, id));
    expect((await post(url, choose)).body).toContain("on its way to Instagram");
    await db().delete(calendarPost).where(eq(calendarPost.videoId, id));
    const archive = (archivedAt: Date | null) =>
      db().update(channel).set({ archivedAt }).where(eq(channel.id, channelId));
    await archive(new Date());
    await act(id, choose, { status: 409 });
    await archive(null);
    await db()
      .update(video)
      .set({ status: "rejected" })
      .where(eq(video.id, id));
    await act(id, choose, { status: 409 });
    expect(await at(id, "thumbnail")).toBe("1:approved");
  });

  describe("the texts for the platforms (V13-3, FR-PP-2)", () => {
    const facebook = { text: "A note for the Page. Comment GIT." };
    const texts = async (id: string, body: object, stepId?: string) =>
      post(
        `/api/steps/${stepId ?? (await latest(id, "publish_pack")).id}/texts`,
        body,
      );
    const input = async (id: string) =>
      (await latest(id, "publish_pack")).input as PublishPackInput;
    const out = (id: string, over: object) =>
      db()
        .insert(calendarPost)
        .values({
          videoId: id,
          platform: "instagram" as const,
          plannedAt: new Date(),
          ...over,
        });

    test("the owner's own words are saved at once, also after it is posted; another cover keeps them", async () => {
      const id = await finished();
      const before = await pack(id);
      const saved = await texts(id, { action: "save", posts: { facebook } });
      expect(VideoDetail.parse(saved.json()).status).toBe("done");
      expect(await at(id, "publish_pack")).toBe("2:approved");
      expect(await pack(id)).toEqual({
        ...before,
        posts: { ...before.posts, facebook },
      });
      // The same again is no new version.
      await texts(id, { action: "save", posts: { facebook } });
      expect(await at(id, "publish_pack")).toBe("2:approved");
      await act(id, { action: "choose", option: 0 });
      expect((await input(id)).kept!.texts.posts).toEqual({
        ...before.posts,
        facebook,
      });
      const f = await file(id, "publish_pack");
      await jobs.complete((await jobOf(id, "publish_pack")).id, {
        output: {
          ...before,
          posts: { ...before.posts, facebook },
          coverAssetId: f,
          zipAssetId: f,
        },
        assetIds: [f],
      });
      await out(id, { postedAt: new Date() });
      const instagram = { caption: "New words. Comment GIT." };
      const r = await texts(id, { action: "save", posts: { instagram } });
      expect(r.statusCode).toBe(200);
      expect((await pack(id)).posts).toMatchObject({ instagram, facebook });
      expect(await status(id)).toBe("done");
    });

    test("an agent writes only the text that is missing, and no new yes is needed", async () => {
      const id = await finished();
      const before = await pack(id);
      await out(id, { postedAt: new Date() });
      const write = { action: "write", platform: "facebook" };
      expect((await texts(id, write)).statusCode).toBe(200);
      expect(await input(id)).toMatchObject({
        write: ["facebook"],
        comment: null,
        ctaKeyword: "GIT",
        kept: { approved: true, texts: { posts: before.posts } },
      });
      expect((await texts(id, write)).statusCode).toBe(409);
      // Not for a worker from before covers; an agent's limit holds it too.
      expect(await claim({ ...NOW, takesCover: undefined })).toBeUndefined();
      // Stopped and tried again, it is still the same task, posted or not.
      await pipeline.cancel((await latest(id, "publish_pack")).id);
      await pipeline.retry((await latest(id, "publish_pack")).id);
      expect((await input(id)).write).toEqual(["facebook"]);
      const f = await file(id, "publish_pack");
      const output = {
        ...before,
        posts: { ...before.posts, facebook },
        coverAssetId: f,
        zipAssetId: f,
      };
      await jobs.complete((await jobOf(id, "publish_pack")).id, {
        output,
        assetIds: [f],
      });
      expect(await at(id, "publish_pack")).toBe("3:approved");
      expect(await pack(id)).toEqual(output);
      expect(await status(id)).toBe("done");
      expect((await texts(id, write)).body).toContain("already");
      await notifications.drain();
      expect(sent).toEqual([]);
      // Its cover changes later: nothing is left to write.
      await db().delete(calendarPost).where(eq(calendarPost.videoId, id));
      await act(id, { action: "choose", option: 0 });
      expect(await input(id)).not.toHaveProperty("write");
      expect((await input(id)).kept!.texts.posts).toHaveProperty("facebook");
    });

    test("after a try that failed the owner can write it; the zip is made again with no agent", async () => {
      const id = await finished();
      const good = await latest(id, "publish_pack");
      await texts(id, { action: "write", platform: "facebook" });
      const save = { action: "save", posts: { facebook } };
      expect((await texts(id, save, good.id)).statusCode).toBe(409);
      await pipeline.cancel((await latest(id, "publish_pack")).id);
      expect((await texts(id, save, good.id)).statusCode).toBe(200);
      expect(await at(id, "publish_pack")).toBe("3:approved");
      expect((await texts(id, save, good.id)).statusCode).toBe(409);
      await texts(id, { action: "zip" });
      const task = await input(id);
      expect(task).not.toHaveProperty("write");
      expect(task.kept).toMatchObject({
        approved: true,
        texts: { posts: { facebook } },
      });
    });

    test("at the gate a saved text still waits for the yes", async () => {
      const id = await atPack();
      await texts(id, { action: "save", posts: { facebook } });
      expect(await at(id, "publish_pack")).toBe("2:waiting_owner");
      expect(await status(id)).toBe("in_progress");
      await texts(id, { action: "zip" });
      expect((await input(id)).kept!.approved).toBe(false);
    });

    test("what cannot be: too long, without the keyword, on its way, another step", async () => {
      const id = await finished();
      const say = async (posts: object) =>
        (await texts(id, { action: "save", posts })).body;
      expect(
        await say({ instagram: { caption: `GIT ${"x".repeat(2200)}` } }),
      ).toContain("at most 2200");
      expect(await say({ facebook: { text: "No word of it" } })).toContain(
        "must name the CTA keyword GIT",
      );
      // What YouTube has early follows a new text; one being posted cannot.
      await out(id, { state: "sending" });
      expect(await say({ instagram: { caption: "Other. GIT" } })).toContain(
        "on its way to Instagram",
      );
      expect(await say({ facebook })).not.toContain("on its way");
      const film = (await latest(id, "final")).id;
      expect((await texts(id, { action: "zip" }, film)).statusCode).toBe(409);
      expect(await at(id, "publish_pack")).toBe("2:approved");
    });

    test("a pack from before the thumbnail step: the owner writes; an agent needs the script", async () => {
      const row = await latest(oldId, "publish_pack");
      const { posts } = row.output as PublishPackOutput;
      const write = { action: "write", platform: "facebook" };
      expect((await texts(oldId, write)).body).toContain("older Studio");
      await texts(oldId, { action: "save", posts: { facebook } });
      expect(await pack(oldId)).toEqual({
        ...(row.output as object),
        posts: { ...posts, facebook },
      });
      await db()
        .delete(step)
        .where(and(eq(step.videoId, oldId), eq(step.version, 2)));
    });

    test("an account alone asks for no text: the channel's list does (FR-PO-12)", async () => {
      const id = await atThumbnail();
      await db().insert(account).values({
        channelId,
        platform: "facebook",
        externalId: "1",
        name: "Page",
        sealed: "x",
        connectedAt: new Date(),
        checkedAt: new Date(),
      });
      await pipeline.gate((await latest(id, "thumbnail")).id, {
        action: "approve",
      });
      await work(id, ["voice", "preview", "final"]);
      const { platforms } = await input(id);
      expect(platforms).not.toContain("facebook");
      expect(platforms).toContain("instagram");
    });
  });

  test("one from before the step stays as it is", async () => {
    const id = await finished();
    await db()
      .delete(step)
      .where(and(eq(step.videoId, id), eq(step.kind, "thumbnail")));
    const before = await all(id);
    await pipeline.repair(id);
    expect(await db().transaction((tx) => pipeline.advance(tx, id))).toEqual({
      started: [],
      done: false,
    });
    expect(await all(id)).toEqual(before);
  });
});

describe("after a change of the script or the storyboard (FR-PL-6)", () => {
  const scene = () => plan().plan.scenes[0]!.id;
  const uses = () => [
    {},
    { uses: { facts: [], lines: [], scenes: [scene()] } },
  ];
  const elsewhere = (b: StoryboardOutput) => {
    b.plan.scenes.at(-1)!.durationMs += 100;
  };
  const there = (b: StoryboardOutput) => {
    b.plan.scenes[0]!.props = {
      ...(b.plan.scenes[0]!.props as object),
      title: "New",
    };
  };

  test("only a change of what the chosen option uses makes an approved one again", async () => {
    const id = await atThumbnail(uses());
    await pipeline.gate((await latest(id, "thumbnail")).id, {
      action: "approve",
    });
    await editBoard(id, elsewhere);
    expect(await at(id, "thumbnail")).toBe("1:approved");
    await act(id, { action: "choose", option: 0 });
    await editBoard(id, there);
    expect(await at(id, "thumbnail")).toBe("2:approved");
    await act(id, { action: "choose", option: 1 });
    // Compared with what it was made from: it did not fit any more.
    await editBoard(id, there);
    expect(await at(id, "thumbnail")).toBe("4:running");
    expect(await shown(id)).not.toBeNull();
  });

  test("one that waits stays at its gate, or is made again, by the same rule", async () => {
    const id = await atThumbnail(uses());
    await editBoard(id, elsewhere);
    expect(await at(id, "thumbnail")).toBe("1:waiting_owner");
    await editBoard(id, there);
    expect(await at(id, "thumbnail")).toBe("2:running");
  });
});

describe("a video from before the step", () => {
  test("0030 keeps the approved cover of a finished video and adds no gate", async () => {
    const before = await all(oldId);
    await pipeline.repair(oldId);
    const detail = VideoDetail.parse(await get(`/api/videos/${oldId}`));
    expect(detail).toMatchObject({ status: "done", noThumbnailStep: true });
    expect(detail.steps).toMatchObject([
      {
        kind: "publish_pack",
        status: "approved",
        output: { coverAssetId: oldCover },
      },
    ]);
    expect(await all(oldId)).toEqual(before);
    expect(
      VideoList.parse(await get("/api/videos")).find((v) => v.id === oldId),
    ).toMatchObject({ coverAssetId: oldCover, thumbnailAssetId: null });
  });

  /** As the version before left it: without the row, and with its pack as it was. */
  async function before(kinds: StepKind[], final: "auto" | "manual" = "auto") {
    const id = await create("Before");
    await pipeline.setMode(id, "final", final);
    await work(id, PLANNED);
    await db()
      .delete(step)
      .where(and(eq(step.videoId, id), eq(step.kind, "thumbnail")));
    // Nothing moves it to the step before the rest is there.
    for (const kind of kinds) {
      await work(id, [kind]);
      if (kind !== "final")
        await db()
          .delete(step)
          .where(and(eq(step.videoId, id), eq(step.kind, "thumbnail")));
    }
    return id;
  }
  const without = async (id: string) =>
    VideoDetail.parse(await get(`/api/videos/${id}`)).noThumbnailStep;

  test("under way, it gets the step at the next look, a final that waits included", async () => {
    const id = await before(["voice", "preview"], "manual");
    expect(await without(id)).toBeUndefined();
    await pipeline.repair(id);
    expect(await at(id, "thumbnail")).toBe("1:running");
  });

  test("past its final it keeps the title card, ends, and shows no missing step", async () => {
    const id = await before(["voice", "preview", "final"]);
    await db()
      .delete(step)
      .where(and(eq(step.videoId, id), eq(step.kind, "thumbnail")));
    await pipeline.repair(id);
    expect(await latest(id, "thumbnail")).toBeUndefined();
    expect(await without(id)).toBe(true);
    expect(await at(id, "publish_pack")).toBe("1:running");
    expect(await cover(id)).toBeUndefined();
    await work(id, ["publish_pack"]);
    await pipeline.repair(id);
    expect(await latest(id, "thumbnail")).toBeUndefined();
    await pipeline.gate((await latest(id, "publish_pack")).id, {
      action: "approve",
    });
    expect((await videos.get(id)).status).toBe("done");
    expect(await without(id)).toBe(true);
    expect(await shown(id)).toBeNull();
  });

  test("past its final, a new storyboard gives it the step", async () => {
    const id = await before(["voice", "preview", "final"]);
    await db()
      .delete(step)
      .where(and(eq(step.videoId, id), eq(step.kind, "thumbnail")));
    await pipeline.repair(id);
    await editBoard(id, (b) => void (b.plan.scenes[0]!.durationMs += 100));
    expect(await at(id, "thumbnail")).toBe("1:running");
    expect(await without(id)).toBeUndefined();
  });
});

describe("its files (FR-UI-8, TRD §9)", () => {
  const filesOf = (videoId: string) =>
    db().select().from(asset).where(eq(asset.videoId, videoId));

  test("the JPEG outlives the 60 days; freeing the video's files takes it too", async () => {
    const id = await atPack();
    const space = new SpaceService(db(), assets);
    expect((await space.overview()).parts).toContainEqual(
      expect.objectContaining({
        videoId: id,
        kind: "thumbnail_jpeg",
        files: 3,
        bytes: 30,
        lastExpiry: null,
      }),
    );
    await db()
      .update(asset)
      .set({ expiresAt: new Date(0) })
      .where(and(eq(asset.videoId, id), eq(asset.ttlClass, "60d")));
    await assets.sweep();
    expect((await filesOf(id)).map((f) => f.kind)).toEqual(
      Array(3).fill("thumbnail_jpeg"),
    );
    const { jpegAssetId } = await chosen(id);
    expect(await shown(id)).toBe(jpegAssetId);
    await db().update(video).set({ status: "done" }).where(eq(video.id, id));
    removed.length = 0;
    await space.free([id], false);
    expect(await filesOf(id)).toEqual([]);
    expect(removed).toContain(`keep/c/${jpegAssetId}`);
    expect(await shown(id)).toBeNull();
  });

  test("deleting a video, also with a thumbnail under way, leaves none of them", async () => {
    const id = await atThumbnail();
    await act(id, { action: "others", comment: "More", variantsOf: null });
    const job = await jobOf(id, "thumbnail");
    const files = (await filesOf(id)).map((f) => f.objectKey);
    removed.length = 0;
    await videos.remove(id);
    expect(removed.toSorted()).toEqual(files.toSorted());
    expect(await jobs.heartbeat(job.id)).toBe(false);
  });
});

test("a channel that is deleted takes its thumbnails with it, one under way included (FR-CH-6)", async () => {
  const id = await atThumbnail();
  await act(id, { action: "others", comment: "More", variantsOf: null });
  const job = await jobOf(id, "thumbnail");
  const files = await db().select().from(asset).where(eq(asset.videoId, id));
  removed.length = 0;
  const [c] = await db()
    .select()
    .from(channel)
    .where(eq(channel.id, channelId));
  await new ChannelDeletion(db(), jobs, videos, assets).remove(channelId, {
    name: c!.name,
    voiceIds: [],
  });
  expect(removed).toEqual(
    expect.arrayContaining(files.map((f) => f.objectKey)),
  );
  expect(await all(id)).toEqual([]);
  expect(await jobs.heartbeat(job.id)).toBe(false);
});

test("the step is in the list between the preview and the final", () => {
  expect(STEP_KINDS.slice(5, 8)).toEqual(["preview", "thumbnail", "final"]);
});
