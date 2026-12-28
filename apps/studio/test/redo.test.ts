import { generateLook } from "@media/schema";
import { studioStatus } from "../src/activity/runs.js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type {
  ScriptOutput,
  StepClaimedJob,
  StepKind,
  StepStatus,
  StoryboardOutput,
} from "@media/schema";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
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
  asset,
  channel,
  event,
  libraryItem,
  step,
  video,
  videoComment,
} from "../src/db/schema.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import type { PipelineEvent } from "../src/notify/notifications.js";
import { PipelineService } from "../src/pipeline/service.js";
import type { AssetService } from "../src/storage/assets.js";
import { VideoService } from "../src/videos/service.js";
import { thumbnailOutput, NEW_WORKER } from "./helpers/thumbnail.js";
import { freshDatabase } from "./helpers/db.js";
import { forgetJobs } from "./helpers/jobs.js";
import { channelInput } from "./helpers/fixtures.js";
import { migrationsUpTo } from "./helpers/migrations.js";
import { placedSound } from "./helpers/sounds.js";

// V12-54 (FR-PL-1, FR-PL-6): a new approved version starts again only the
// steps that use something that changed. The worker is played with the recorded
// outputs of the real jobs.

const fixture = (path: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../worker/test/fixtures/${path}.json`, import.meta.url),
      "utf8",
    ),
  );
const brief = fixture("research/text-brief") as { avoid: string[] };
const script = fixture("script/en-script") as ScriptOutput;

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let jobs: JobService;
let pipeline: PipelineService;
let videos: VideoService;
let channelId: string;
const told: PipelineEvent[] = [];
const db = () => fresh.database.db;

/** Every step passes on its own, but the pack: the video stays open to changes. */
const modes = {
  research: "auto",
  script: "auto",
  storyboard: "auto",
  voice: "auto",
  preview: "auto",
  thumbnail: "auto",
  final: "auto",
} as const;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url, {
    heartbeatSeconds: 30,
    monitorIntervalSeconds: 1,
    expireInSeconds: 60,
    retryDelaySeconds: 1,
  });
  const assets = { verify: async () => undefined } as unknown as AssetService;
  jobs = new JobService(db(), queue, assets);
  jobs.onEvent((e) => told.push(e));
  pipeline = new PipelineService(db(), jobs);
  videos = new VideoService(db(), pipeline);
  await jobs.start();
  const [c] = await db()
    .insert(channel)
    .values({ ...channelInput("redo"), defaultModes: modes })
    .returning({ id: channel.id });
  channelId = c!.id;
}, 60_000);
beforeEach(() => forgetJobs(db()));

afterAll(async () => {
  await queue?.stop();
  await fresh?.drop();
});

async function file(expiresAt: Date | null = null) {
  const id = randomUUID();
  await db()
    .insert(asset)
    .values({
      id,
      kind: "voice_take",
      ttlClass: "14d",
      objectKey: `ttl-14d/redo/${id}`,
      bytes: 10,
      sha256: "a".repeat(64),
      mime: "audio/wav",
      expiresAt,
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

/** What the worker answers; `over` replaces the recorded output of a step. */
async function resultFor(
  kind: StepClaimedJob["kind"],
  over: Partial<Record<StepKind | "drawing", unknown>>,
) {
  const a = await file();
  const outputs: Partial<Record<StepClaimedJob["kind"], unknown>> = {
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
    thumbnail: thumbnailOutput(a, a),
    publish_pack: {
      coverTitle: "Stop typing git twice",
      posts: {
        instagram: { caption: "Three aliases. Comment GIT." },
        tiktok: { caption: "Comment GIT for the aliases" },
        youtube_shorts: null,
      },
      hashtags: ["#git", "#devtips", "#terminal"],
      ctaKeyword: "GIT",
      coverAssetId: a,
      zipAssetId: a,
    },
  };
  return { output: over[kind] ?? outputs[kind], assetIds: [a] };
}

/** Jobs the queue gave before their turn. */
const held: StepClaimedJob[] = [];
async function claim(videoId: string, kind: StepKind): Promise<StepClaimedJob> {
  const { id } = await latest(videoId, kind);
  for (;;) {
    const at = held.findIndex((j) => j.stepId === id);
    if (at >= 0) return held.splice(at, 1)[0]!;
    const job = await jobs.claim({
      waitMs: 5_000,
      pollMs: 20,
      worker: NEW_WORKER,
    });
    if (!job) throw new Error(`no job for the ${kind}`);
    held.push(job as StepClaimedJob);
  }
}
async function work(
  videoId: string,
  kinds: readonly StepKind[],
  over: Partial<Record<StepKind, unknown>> = {},
) {
  for (const kind of kinds) {
    const job = await claim(videoId, kind);
    await jobs.complete(job.id, await resultFor(job.kind, over));
  }
}

const all = (videoId: string) =>
  db()
    .select()
    .from(step)
    .where(eq(step.videoId, videoId))
    .orderBy(asc(step.kind), asc(step.version));
const latest = async (videoId: string, kind: StepKind) =>
  (await all(videoId)).filter((s) => s.kind === kind).at(-1)!;
/** The latest version of each step after the script, as `voice@1:approved`. The thumbnail has a file of its own (`thumbnail-step.test.ts`). */
const now = async (videoId: string) => {
  const last = new Map((await all(videoId)).map((s) => [s.kind, s]));
  return [...last.values()]
    .filter(
      (s) => !["topic", "research", "script", "thumbnail"].includes(s.kind),
    )
    .map((s) => `${s.kind}@${s.version}:${s.status}`);
};
const jobsOf = async (videoId: string, kind: StepKind) =>
  (
    await db().execute(
      sql`SELECT 1 FROM pgboss.job j JOIN step s ON s.id::text = j.data->>'stepId'
          WHERE s.video_id = ${videoId} AND s.kind = ${kind} AND j.name = 'media-jobs'`,
    )
  ).rows.length;
const keptOf = async (videoId: string) =>
  (
    await db()
      .select()
      .from(event)
      .where(and(eq(event.videoId, videoId), eq(event.type, "step_kept")))
      .orderBy(asc(event.id))
  ).map((e) => `${e.stepKind}@${e.stepVersion}`);

const create = async (title: string) =>
  (
    await videos.create({
      channelId,
      title,
      topic: { type: "text", text: "git aliases that save typing" },
    })
  ).id;

const SCRIPTED = ["research", "script"] as const;
const FILMED = [
  "storyboard",
  "voice",
  "preview",
  "thumbnail",
  "final",
] as const;
/** A video at its last gate: all is approved, and the pack waits. */
async function atPack(
  title: string,
  over: Partial<Record<StepKind, unknown>> = {},
) {
  await forgetJobs(db()); // What another video of the channel left unfinished.
  const videoId = await create(title);
  await work(videoId, [...SCRIPTED, ...FILMED, "publish_pack"], over);
  expect(await now(videoId)).toEqual([
    "storyboard@1:approved",
    "voice@1:approved",
    "preview@1:approved",
    "final@1:approved",
    "publish_pack@1:waiting_owner",
  ]);
  return videoId;
}
const edit = async (videoId: string, kind: StepKind, output: unknown) =>
  pipeline.gate((await latest(videoId, kind)).id, { action: "edit", output });

/** The same plan, with another reason: nothing a later step uses. */
const reasoned = () => ({ ...plan(), rationale: "Said in other words." });
/** Another plan. */
const shorter = () => {
  const output = plan();
  output.plan.scenes[0]!.durationMs += 100;
  return output;
};
/** The same words, chosen for another reason: the voice does not use it. */
const reasonedScript = { ...script, rationale: "Said in other words." };

describe("pictures of the film (FR-RD-2, V12-64)", () => {
  const render = (ahead = true) =>
    jobs.claim({
      waitMs: 0,
      pollMs: 5,
      lane: "render",
      worker: {
        runtime: "linux-cpu",
        takesRedraw: true,
        measures: true,
        ...(ahead && { drawsAhead: true as const }),
      },
    });
  const ready = async () => {
    const id = await create("Ahead");
    await work(id, [...SCRIPTED, "storyboard"]);
    expect(await render()).toBeUndefined();
    await work(id, ["voice"]);
    return id;
  };
  const count = async (id: string) =>
    (
      await db().execute(
        sql`select id from pgboss.job where name='media-jobs' and data->>'picturesFor'=${id}`,
      )
    ).rows.length;
  test("once, only for a new worker, beside preview. A final waits for its own pictures", async () => {
    const id = await ready();
    expect(await render(false)).toBeUndefined();
    await pipeline.repair();
    const pictures = await render();
    expect(pictures?.kind).toBe("pictures");
    expect((await studioStatus(db())).jobs).toContainEqual(
      expect.objectContaining({
        videoId: id,
        kind: "pictures",
        state: "running",
        stepId: null,
      }),
    );
    await work(id, ["preview"]);
    expect(await render()).toBeUndefined();
    await jobs.complete(pictures!.id, { attempt: 1, output: {}, assetIds: [] });
    const final = await render();
    expect(final?.kind).toBe("final");
    expect(final?.input).toEqual({
      ...(pictures!.input as object),
      measure: true,
    });
    expect(final?.input).toMatchObject({ redraw: false, check: true });
    await jobs.complete(final!.id, await resultFor("final", {}));
    expect(await count(id)).toBe(1);
  });
  test("failure leaves no gate, failure, retry or repair, and a final can still start", async () => {
    const id = await ready();
    const pictures = await render();
    const before = await all(id);
    const n = told.length;
    await jobs.fail(pictures!.id, {
      reason: "error",
      detail: "render failed",
      attempt: 1,
    });
    expect((await queue.getJob(pictures!.id))?.state).toBe("failed");
    await pipeline.repair();
    await pipeline.repair();
    expect(await count(id)).toBe(1);
    expect(await all(id)).toEqual(before);
    expect(told).toHaveLength(n);
    await work(id, ["preview"]);
    expect((await render())?.kind).toBe("final");
  });
  test("a final goes before another video's pictures and replaces its own waiting job", async () => {
    const id = await ready();
    await pipeline.setMode(id, "preview", "manual");
    await work(id, ["preview"]);
    const other = await create("Other");
    await work(other, [...SCRIPTED, "storyboard", "voice", "preview"]);
    const first = await render();
    expect(first?.kind).toBe("final");
    await jobs.complete(first!.id, await resultFor("final", {}));
    const pictures = await render();
    expect(pictures?.kind).toBe("pictures");
    await pipeline.gate((await latest(id, "preview")).id, {
      action: "reject",
      reason: "discard",
    });
    expect(await jobs.heartbeat(pictures!.id)).toBe(false);
    expect(await render()).toBeUndefined();
  });
  test.each(["storyboard", "voice", "discard", "cancel"] as const)(
    "%s stops the pictures",
    async (change) => {
      const id = await ready();
      const pictures = await render();
      const preview = await latest(id, "preview");
      if (change === "discard") {
        await pipeline.setMode(id, "preview", "manual");
        await work(id, ["preview"]);
        await pipeline.gate(preview.id, {
          action: "reject",
          reason: "discard",
        });
      } else if (change === "cancel") await pipeline.cancel(preview.id);
      else
        await pipeline.gate((await latest(id, change)).id, {
          action: "regenerate",
          comment: "Change it",
        });
      expect(await jobs.heartbeat(pictures!.id)).toBe(false);
      expect(
        (await studioStatus(db())).jobs.some(
          (j) => j.videoId === id && j.kind === "pictures",
        ),
      ).toBe(false);
    },
  );
  test("a presenter is drawn in one piece, only at the final", async () => {
    const id = await create("Presenter");
    await work(id, [...SCRIPTED, "storyboard"]);
    const seed = "presenter";
    await db()
      .update(channel)
      .set({
        avatar: {
          seed,
          presence: "always",
          look: generateLook(seed, { accent: "#7ee787", fg: "#f5f7fa" }),
        },
      })
      .where(eq(channel.id, channelId));
    try {
      await work(id, ["voice"]);
      expect((await latest(id, "preview")).status).toBe("running");
      expect(await count(id)).toBe(0);
    } finally {
      await db()
        .update(channel)
        .set({ avatar: null })
        .where(eq(channel.id, channelId));
    }
  });
});

describe("a new version starts again only what uses it (FR-PL-6)", () => {
  test("a new storyboard keeps the voice: no job, the same version, still approved", async () => {
    const id = await atPack("New storyboard");
    const voice = await latest(id, "voice");
    await edit(id, "storyboard", shorter());
    expect(await latest(id, "voice")).toEqual(voice);
    expect(await jobsOf(id, "voice")).toBe(1);
    expect(await now(id)).toEqual([
      "storyboard@2:approved",
      "voice@1:approved",
      "preview@2:running",
      "final@1:stale",
      "publish_pack@1:stale",
    ]);
    expect((await latest(id, "preview")).input).toMatchObject({
      storyboardStepVersion: 2,
      voiceStepVersion: 1,
      voice: voice.output,
    });
  });

  test("a version that changes nothing used brings the steps back approved, with no job and no gate; one never approved is made again", async () => {
    const id = await atPack("Same plan");
    const gates = told.length;
    await edit(id, "storyboard", reasoned());
    expect(await now(id)).toEqual([
      "storyboard@2:approved",
      "voice@1:approved",
      "preview@1:approved",
      "final@1:approved",
      // It waited for the owner, who never approved it.
      "publish_pack@2:running",
    ]);
    expect(await latest(id, "preview")).toMatchObject({
      stale: false,
      keepable: false,
    });
    expect(await jobsOf(id, "preview")).toBe(1);
    expect(await jobsOf(id, "final")).toBe(1);
    expect(await keptOf(id)).toEqual(["preview@1", "thumbnail@1", "final@1"]);
    expect(told).toHaveLength(gates);
    // The next change finds it as any approved version.
    await edit(id, "storyboard", shorter());
    expect((await now(id))[2]).toBe("preview@2:running");
  });

  test("a new script: the voice stays when its words do; the storyboard, which reads all of it, is made beside it", async () => {
    const id = await atPack("Script");
    await edit(id, "script", reasonedScript);
    expect((await now(id)).slice(0, 3)).toEqual([
      "storyboard@2:running",
      "voice@1:approved",
      "preview@1:stale",
    ]);
    const other = structuredClone(script);
    other.sections[1]!.text += " Really.";
    await edit(id, "script", other);
    expect((await now(id)).slice(0, 3)).toEqual([
      "storyboard@3:running",
      "voice@2:running",
      "preview@1:stale",
    ]);
  });

  test("a new take makes the film again, never the storyboard; the pack stays when the owner had approved it", async () => {
    const id = await atPack("New take");
    await pipeline.gate((await latest(id, "voice")).id, {
      action: "regenerate",
      comment: "",
    });
    // The owner approves the pack while the voice is spoken again.
    const pack = await latest(id, "publish_pack");
    await pipeline.gate(pack.id, { action: "approve" });
    expect(
      (await db().select().from(video).where(eq(video.id, id)))[0]!.status,
    ).toBe("in_progress");
    await work(id, ["voice", "preview", "final"]);
    expect(await now(id)).toEqual([
      "storyboard@1:approved",
      "voice@2:approved",
      "preview@2:approved",
      "final@2:approved",
      "publish_pack@1:approved",
    ]);
    expect(await keptOf(id)).toEqual(["publish_pack@1"]);
    expect(
      (await db().select().from(video).where(eq(video.id, id)))[0]!.status,
    ).toBe("done");
  });

  test("the owner's sounds stay with a kept preview; other sounds make the film again", async () => {
    const sounds = [placedSound("m1", ["cc0-door", "cc0-bell"])];
    const assetIds = sounds.flatMap((s) => s.choices);
    for (const c of assetIds) c.assetId = await file();
    const preview = { storyboardStepVersion: 1, voiceStepVersion: 1, sounds };
    const videoId = await create("Sounds");
    await work(videoId, [...SCRIPTED, "storyboard", "voice"]);
    const job = await claim(videoId, "preview");
    await jobs.complete(job.id, {
      output: preview,
      assetIds: assetIds.map((c) => c.assetId),
    });
    await work(videoId, ["final"]);
    const other = structuredClone(preview);
    other.sounds[0]!.chosen = 1;
    await edit(videoId, "preview", other);
    expect((await latest(videoId, "final")).version).toBe(2);
    await work(videoId, ["final"]);
    await edit(videoId, "storyboard", reasoned());
    expect(await latest(videoId, "preview")).toMatchObject({
      version: 2,
      status: "approved",
      output: other,
    });
    expect((await latest(videoId, "final")).version).toBe(2);
  });
});

test("another topic makes the research again; the same one does not (FR-PL-6)", async () => {
  const id = await atPack("Topic");
  const topic = { type: "text", text: "git aliases that save typing" };
  await edit(id, "topic", { title: "Topic", topic });
  expect(await latest(id, "research")).toMatchObject({
    version: 1,
    status: "approved",
  });
  await edit(id, "topic", {
    title: "Topic",
    topic: { ...topic, text: "bash" },
  });
  expect((await latest(id, "research")).version).toBe(2);
});

describe("what the owner did by hand or asked for", () => {
  /** A new brief with the same facts and pictures, and the same script after it. */
  const sameScript = async (id: string) => {
    await edit(id, "research", { ...brief, avoid: [...brief.avoid, "Hype."] });
    expect((await latest(id, "script")).status).toBe("running");
    await work(id, ["script"]);
  };
  const comment = async (id: string, text: string) =>
    videos.comment((await latest(id, "preview")).id, {
      atMs: 1_000,
      text,
      context: { scene: null, words: "" },
    });

  test("an edit by hand survives a change that it does not use, with the comments it answers", async () => {
    const id = await atPack("By hand");
    await comment(id, "Shorter opening");
    await edit(id, "storyboard", shorter());
    await work(id, ["preview", "final"]);
    await sameScript(id);
    expect(await latest(id, "storyboard")).toMatchObject({
      version: 2,
      status: "approved",
      output: shorter(),
    });
    expect(await latest(id, "voice")).toMatchObject({
      version: 1,
      status: "approved",
    });
    expect(await keptOf(id)).toContain("storyboard@2");
  });

  test("a comment that no version has read makes the steps that read comments again; a read one does not", async () => {
    const id = await atPack("Comments");
    await comment(id, "The opening is slow");
    // Nothing starts for a comment alone.
    expect((await now(id))[0]).toBe("storyboard@1:approved");
    await sameScript(id);
    const again = await latest(id, "storyboard");
    expect(again).toMatchObject({ version: 2, status: "running" });
    expect(again.input).toMatchObject({
      comment: expect.stringContaining("The opening is slow"),
    });
    // The voice has no agent to read it.
    expect((await latest(id, "voice")).version).toBe(1);
    await work(id, ["storyboard"]);
    await db()
      .update(videoComment)
      .set({ text: "The opening is slow", updatedAt: sql`created_at` });
    await edit(id, "research", brief);
    await work(id, ["script"]);
    expect(await latest(id, "storyboard")).toMatchObject({
      version: 2,
      status: "approved",
    });
  });

  test("a version read without its comment, and not made by hand, is made again", async () => {
    const id = await atPack("Reopened");
    await comment(id, "Louder");
    // As if it was closed when the version was made, and opened again since.
    await db()
      .update(videoComment)
      .set({ updatedAt: new Date(0) })
      .where(eq(videoComment.videoId, id));
    await sameScript(id);
    expect((await latest(id, "storyboard")).version).toBe(2);
  });

  test("another voice chosen while the take is stale speaks the next one", async () => {
    const id = await atPack("Voice");
    await edit(id, "research", { ...brief, avoid: ["Hype."] });
    expect((await latest(id, "voice")).status).toBe("stale");
    await pipeline.setVoice(id, { libraryVoice: "am_michael" });
    await work(id, ["script"]);
    const voice = await latest(id, "voice");
    expect(voice).toMatchObject({ version: 2, status: "running" });
    expect(voice.input).toMatchObject({ voice: { voice: "am_michael" } });
  });
});

test("a voice the owner chose before the take went stale is not lost: the next take speaks with it", async () => {
  const id = await atPack("Voice before");
  await pipeline.setVoice(id, { libraryVoice: "am_michael" });
  // The take stays until something has it looked at again.
  expect((await latest(id, "voice")).status).toBe("approved");
  await edit(id, "script", reasonedScript);
  expect(await latest(id, "voice")).toMatchObject({
    version: 2,
    status: "running",
    input: { voice: { voice: "am_michael" } },
  });
  await work(id, ["voice"]);
  // Spoken by it: kept from now on.
  await edit(id, "script", script);
  expect((await latest(id, "voice")).version).toBe(2);
});

describe("what never starts a redo, and what cannot be kept", () => {
  test("the channel's settings, its voice, version numbers and other videos do not", async () => {
    const id = await atPack("Settings");
    const before = await db()
      .select()
      .from(channel)
      .where(eq(channel.id, channelId));
    await db()
      .update(channel)
      .set({
        styleMd: "# Another style\nSpeak at 150–170 words per minute.",
        // This one reads the script line by line, the take did not.
        voice: { source: "library", engine: "qwen3", voice: "Aiden" },
        ctaKeyword: "OTHER",
        agentOrder: ["codex-cli"],
      })
      .where(eq(channel.id, channelId));
    await db().insert(libraryItem).values({
      scope: "global",
      kind: "sfx",
      key: "cc0-other-video",
      version: 1,
      licence: "CC0",
      source: "test",
    });
    try {
      await edit(id, "script", reasonedScript);
      expect((await latest(id, "voice")).version).toBe(1);
      await edit(id, "script", script);
      expect(await latest(id, "voice")).toMatchObject({
        version: 1,
        status: "approved",
      });
      await db()
        .update(channel)
        .set({ ctaKeyword: before[0]!.ctaKeyword })
        .where(eq(channel.id, channelId));
      const other = await atPack("Settings (2)");
      expect((await latest(other, "voice")).input).toHaveProperty("lines");
      await edit(other, "storyboard", reasoned());
      expect((await now(other)).slice(2, 4)).toEqual([
        "preview@1:approved",
        "final@1:approved",
      ]);
      // Spoken line by line: another mood is another take, whoever speaks now.
      await db()
        .update(channel)
        .set({ voice: before[0]!.voice })
        .where(eq(channel.id, channelId));
      const moods = structuredClone(script);
      moods.sections[1]!.moods = ["whispered"];
      await edit(other, "script", moods);
      expect((await latest(other, "voice")).version).toBe(2);
    } finally {
      const { styleMd, voice, ctaKeyword, agentOrder } = before[0]!;
      await db()
        .update(channel)
        .set({ styleMd, voice, ctaKeyword, agentOrder })
        .where(eq(channel.id, channelId));
    }
  });

  test("a version whose files are gone, or about to go, is made again", async () => {
    const id = await atPack("Files");
    const fileOf = async (kind: StepKind) =>
      Object.values((await latest(id, kind)).output as object).find(
        (v): v is string => /^[0-9a-f-]{36}$/.test(String(v)),
      )!;
    await db()
      .update(asset)
      .set({ expiresAt: new Date(Date.now() + 3_600_000) })
      .where(eq(asset.id, await fileOf("final")));
    await edit(id, "storyboard", reasoned());
    expect((await now(id)).slice(2, 4)).toEqual([
      "preview@1:approved",
      "final@2:running",
    ]);
    // The take is not stale after a new storyboard: it is spoken again all the same.
    await db()
      .delete(asset)
      .where(eq(asset.id, await fileOf("voice")));
    await edit(id, "storyboard", shorter());
    expect((await now(id)).slice(0, 3)).toEqual([
      "storyboard@3:approved",
      "voice@2:running",
      "preview@1:stale",
    ]);
    await work(id, ["voice"]);
    expect((await now(id))[2]).toBe("preview@2:running");
  });

  test("an approved take with an hour left, or in an older format, is spoken again before a new preview", async () => {
    for (const spoil of [
      async (output: { audioAssetId: string }) =>
        db()
          .update(asset)
          .set({ expiresAt: new Date(Date.now() + 3_600_000) })
          .where(eq(asset.id, output.audioAssetId)),
      async (_: unknown, stepId: string) =>
        db()
          .update(step)
          .set({ output: { file: "from before" } })
          .where(eq(step.id, stepId)),
    ]) {
      const id = await atPack("Old take");
      const take = await latest(id, "voice");
      await spoil(take.output as { audioAssetId: string }, take.id);
      await edit(id, "storyboard", shorter());
      expect((await now(id)).slice(1, 3)).toEqual([
        "voice@2:running",
        "preview@1:stale",
      ]);
      await work(id, ["voice"]);
      expect((await latest(id, "preview")).input).toMatchObject({
        voiceStepVersion: 2,
      });
    }
  });

  test("a version in the format of an older Studio, input or output, is made again", async () => {
    for (const old of [
      { input: { storyboardStepVersion: 1, voiceStepVersion: 1 } },
      { output: { sounds: "none" } },
    ]) {
      const id = await atPack("Old format");
      await db()
        .update(step)
        .set(old)
        .where(eq(step.id, (await latest(id, "preview")).id));
      await edit(id, "storyboard", reasoned());
      expect((await now(id))[2]).toBe("preview@2:running");
    }
    const id = await atPack("Old voice");
    await db()
      .update(step)
      .set({ input: { text: "from before" } })
      .where(eq(step.id, (await latest(id, "voice")).id));
    await edit(id, "script", reasonedScript);
    expect((await latest(id, "voice")).version).toBe(2);
  });
});

/** A video whose steps are in these states, written directly, with real outputs and no job. */
async function seed(states: Partial<Record<StepKind, StepStatus>>) {
  const [v] = await db()
    .insert(video)
    .values({
      channelId,
      title: "Seeded",
      topic: { type: "text", text: "git" },
    })
    .returning({ id: video.id });
  for (const [kind, status] of Object.entries({
    topic: "approved",
    research: "approved",
    script: "approved",
    ...states,
  }) as [StepKind, StepStatus][])
    await db()
      .insert(step)
      .values({
        videoId: v!.id,
        kind,
        version: 1,
        status,
        output:
          kind === "topic"
            ? { title: "Seeded", topic: { type: "text", text: "git" } }
            : ["approved", "waiting_owner"].includes(status)
              ? (await resultFor(kind, {})).output
              : null,
      });
  return v!.id;
}

describe("two active steps in one video (FR-PL-1)", () => {
  const ROUNDS = 40;

  test(`the storyboard and the voice approved at the same moment start the preview once, ${ROUNDS} times`, async () => {
    const wrong: string[] = [];
    for (let i = 0; i < ROUNDS; i += 1) {
      const id = await seed({
        storyboard: "waiting_owner",
        voice: "waiting_owner",
      });
      const [a, b] = [
        await latest(id, "storyboard"),
        await latest(id, "voice"),
      ];
      const done = await Promise.allSettled(
        (i % 2 ? [a, b] : [b, a]).map((s) =>
          pipeline.gate(s.id, { action: "approve" }),
        ),
      );
      const said = [
        ...done.map((d) => d.status),
        ...(await now(id)),
        `${await jobsOf(id, "preview")} job`,
      ].join(" ");
      if (
        said !==
        "fulfilled fulfilled storyboard@1:approved voice@1:approved preview@1:running 1 job"
      )
        wrong.push(said);
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  test("two results on auto at the same moment, too", async () => {
    for (let i = 0; i < 10; i += 1) {
      const id = await create(`Both ${i}`);
      await work(id, SCRIPTED);
      const both = [await claim(id, "storyboard"), await claim(id, "voice")];
      await Promise.all(
        both.map(async (job) =>
          jobs.complete(job.id, await resultFor(job.kind, {})),
        ),
      );
      expect(await now(id)).toEqual([
        "storyboard@1:approved",
        "voice@1:approved",
        "preview@1:running",
      ]);
      expect(await jobsOf(id, "preview")).toBe(1);
    }
  }, 60_000);

  test("cancel, retry and a usage limit touch one step only", async () => {
    const id = await create("Two at once");
    await work(id, SCRIPTED);
    const board = await claim(id, "storyboard");
    const voice = await claim(id, "voice");
    await pipeline.cancel(voice.stepId);
    expect(await jobs.heartbeat(voice.id)).toBe(false);
    expect(await jobs.heartbeat(board.id)).toBe(true);
    await jobs.fail(board.id, {
      reason: "usage_limit",
      detail: "every agent is limited",
      retryAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(await now(id)).toEqual([
      "storyboard@1:paused_usage_limit",
      "voice@1:failed",
    ]);
    await pipeline.retry(voice.stepId);
    // The late report of the stopped attempt changes nothing.
    expect(await jobs.complete(voice.id, await resultFor("voice", {}))).toEqual(
      { status: "ignored" },
    );
    await work(id, ["voice"]);
    expect(await now(id)).toEqual([
      "storyboard@1:paused_usage_limit",
      "voice@2:approved",
    ]);
  });

  test("a rejected video stops the step that is made beside its gate", async () => {
    const id = await create("Rejected");
    await pipeline.setMode(id, "storyboard", "manual");
    await work(id, [...SCRIPTED, "storyboard"]);
    const voice = await claim(id, "voice");
    const before = told.length;
    await pipeline.gate((await latest(id, "storyboard")).id, {
      action: "reject",
      reason: "no",
    });
    expect(await jobs.heartbeat(voice.id)).toBe(false);
    expect(await jobs.complete(voice.id, await resultFor("voice", {}))).toEqual(
      { status: "ignored" },
    );
    expect((await latest(id, "voice")).status).toBe("failed");
    expect(told).toHaveLength(before);
  });

  test("a rejected video leaves no unread news, of its other gate either", async () => {
    const id = await create("Two gates");
    for (const kind of ["storyboard", "voice"] as const)
      await pipeline.setMode(id, kind, "manual");
    await work(id, [...SCRIPTED, "storyboard", "voice"]);
    const unread = async () =>
      (
        await db()
          .select()
          .from(event)
          .where(
            and(
              eq(event.videoId, id),
              eq(event.type, "gate_opened"),
              isNull(event.readAt),
            ),
          )
      ).map((e) => e.stepKind);
    // One notification for the video: the newest, which speaks for both.
    expect(await unread()).toEqual(["voice"]);
    await pipeline.gate((await latest(id, "storyboard")).id, {
      action: "reject",
      reason: "no",
    });
    expect(await unread()).toEqual([]);
  });

  test("the repair pass sends both lost jobs, and starts the voice an older Studio had not reached", async () => {
    const lost = await seed({ storyboard: "running", voice: "running" });
    const older = await seed({ storyboard: "waiting_owner" });
    const repairs = await pipeline.repair();
    expect(repairs).toContainEqual({
      videoId: lost,
      started: ["storyboard", "voice"],
      done: false,
    });
    expect(repairs).toContainEqual({
      videoId: older,
      started: ["voice"],
      done: false,
    });
    expect(await pipeline.repair()).toEqual([]);
  });
});

test("a video from before the migration: what was stale then is made again, what is approved now can be kept", async () => {
  const old = await freshDatabase();
  try {
    await runMigrations(old.database, migrationsUpTo(22));
    // The real rows of a video at its pack, copied into the older tables.
    const id = await atPack("Older");
    const rows = async (table: string, where: string) =>
      (
        await db().execute(
          sql.raw(`SELECT to_jsonb(t) AS r FROM ${table} t WHERE ${where}`),
        )
      ).rows.map((r) => r.r as Record<string, unknown>);
    const copy = async (table: string, r: Record<string, unknown>) =>
      old.database.db.execute(
        sql`INSERT INTO ${sql.identifier(table)} SELECT * FROM jsonb_populate_record(null::${sql.identifier(table)}, ${JSON.stringify(r)}::jsonb)`,
      );
    for (const r of await rows("channel", `id = '${channelId}'`))
      await copy("channel", r);
    for (const r of await rows("video", `id = '${id}'`)) await copy("video", r);
    for (const r of await rows("asset", "true"))
      await copy("asset", { ...r, video_id: null, channel_id: null });
    for (const r of await rows("step", `video_id = '${id}'`))
      // There was no thumbnail then.
      if (r.kind !== "thumbnail")
        await copy(
          "step",
          r.kind === "final" ? { ...r, status: "stale", stale: true } : r,
        );
    await runMigrations(old.database);

    const queue = new JobQueue(old.url);
    const jobs = new JobService(old.database.db, queue);
    const pipeline = new PipelineService(old.database.db, jobs);
    await jobs.start();
    try {
      const steps = () =>
        old.database.db
          .select()
          .from(step)
          .orderBy(asc(step.kind), asc(step.version));
      expect((await steps()).every((s) => !s.keepable)).toBe(true);
      const board = (await steps()).find((s) => s.kind === "storyboard")!;
      await pipeline.gate(board.id, { action: "edit", output: reasoned() });
      expect(
        (await steps())
          .filter((s) => ["voice", "preview", "final"].includes(s.kind))
          .map((s) => `${s.kind}@${s.version}:${s.status}`),
      ).toEqual([
        "voice@1:approved",
        "preview@1:approved",
        "final@1:stale",
        "final@2:running",
      ]);
    } finally {
      await queue.stop();
    }
  } finally {
    await old.drop();
  }
}, 60_000);
