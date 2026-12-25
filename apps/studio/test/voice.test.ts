import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  ClaimedJob,
  type StepClaimedJob,
  DEFAULT_PACE,
  narration,
  narrationBeats,
  PreviewInput,
  VideoDetail,
  type ScriptOutput,
  type StepKind,
  type StoryboardOutput,
} from "@media/schema";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { buildServer } from "../src/index.js";
import { runMigrations } from "../src/db/migrate.js";
import { channel } from "../src/db/schema.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { AssetService } from "../src/storage/assets.js";
import type { ObjectStore } from "../src/storage/object-store.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import { freshStore } from "./helpers/storage.js";

// V1-17: the voice step reads the approved script in the channel's voice;
// the Studio holds the take to −14 LUFS ±1 and gaps ≤ 0.4 s (FR-VO-2), with
// word timings (FR-VO-5), and to an audio file the job uploaded.
const TOKEN = "voice-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const worker = (path: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../../worker/test/fixtures/${path}.json`, import.meta.url),
      "utf8",
    ),
  );

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let store: ObjectStore;
let queue: JobQueue;
let app: FastifyInstance;
let channelId: string;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  store = await freshStore();
  const assets = new AssetService(fresh.database.db, store);
  queue = new JobQueue(fresh.url, {
    heartbeatSeconds: 10,
    monitorIntervalSeconds: 1,
    expireInSeconds: 60,
    retryDelaySeconds: 1,
  });
  const jobs = new JobService(fresh.database.db, queue, assets);
  await jobs.start();
  app = buildServer({
    db: fresh.database.db,
    jobs,
    assets,
    workerToken: TOKEN,
    claimWaitMs: 1_500,
    claimPollMs: 100,
  });
  const [c] = await fresh.database.db
    .insert(channel)
    .values(channelInput())
    .returning({ id: channel.id });
  channelId = c!.id;
}, 60_000);

afterAll(async () => {
  await app?.close();
  await queue?.stop();
  store?.destroy();
  await fresh?.drop();
});

async function claimFor(stepId: string): Promise<StepClaimedJob> {
  for (let i = 0; i < 40; i += 1) {
    const r = await app.inject({
      method: "POST",
      url: "/api/worker/jobs/claim",
      headers: auth,
    });
    if (r.statusCode !== 200) continue;
    const job = ClaimedJob.parse(r.json().job);
    if ("stepId" in job && job.stepId === stepId) return job;
  }
  throw new Error(`no job for step ${stepId}`);
}
const post = (url: string, payload: object) =>
  app.inject({ method: "POST", url, headers: auth, payload });
const complete = (job: ClaimedJob, output: unknown, assetIds: string[] = []) =>
  post(`/api/worker/jobs/${job.id}/complete`, { output, assetIds });
async function detail(id: string): Promise<VideoDetail> {
  return VideoDetail.parse(
    (await app.inject({ method: "GET", url: `/api/videos/${id}` })).json(),
  );
}
const latest = (v: VideoDetail, kind: StepKind) =>
  v.steps.filter((s) => s.kind === kind).at(-1)!;
const approve = (stepId: string) =>
  app.inject({
    method: "POST",
    url: `/api/steps/${stepId}/gate`,
    payload: { action: "approve" },
  });

/** Runs a step's job with `output` and approves it. */
async function pass(id: string, kind: StepKind, output: unknown) {
  const s = latest(await detail(id), kind);
  expect((await complete(await claimFor(s.id), output)).statusCode).toBe(200);
  expect((await approve(s.id)).statusCode).toBe(200);
}

/** A video whose storyboard is approved: its voice step is running. */
async function storyboarded(): Promise<string> {
  const r = await app.inject({
    method: "POST",
    url: "/api/videos",
    payload: {
      channelId,
      title: "Git aliases",
      topic: { type: "text", text: "git aliases that save typing" },
    },
  });
  const id = r.json().id as string;
  await pass(id, "research", worker("research/text-brief"));
  await pass(id, "script", worker("script/en-script"));
  const plan = structuredClone(worker("storyboard/plan")) as StoryboardOutput;
  plan.plan.channelId = channelId;
  await pass(id, "storyboard", plan);
  return id;
}

/** The worker's upload: an asset row, then a PUT of the bytes. */
async function upload(
  job: ClaimedJob,
  kind = "voice_take",
  mime = "audio/wav",
  text = "some bytes",
): Promise<string> {
  const audio = Buffer.from(`${kind}: ${text}`);
  const created = await post("/api/worker/assets", {
    kind,
    bytes: audio.length,
    sha256: createHash("sha256").update(audio).digest("hex"),
    mime,
    jobId: job.id,
  });
  const { assetId, uploadUrl } = created.json();
  const put = await fetch(uploadUrl, {
    method: "PUT",
    body: new Uint8Array(audio),
    headers: { "content-type": mime },
  });
  expect(put.status).toBe(200);
  return assetId as string;
}

const take = (audioAssetId: string, over: object = {}) => ({
  audioAssetId,
  durationMs: 42_106,
  integratedLufs: -14.3,
  longestGapMs: 357,
  words: [
    { text: "Three", startMs: 10, endMs: 340, highlight: false },
    { text: "aliases,", startMs: 340, endMs: 940, highlight: false },
  ],
  ...over,
});

describe("voice step (FR-VO-1, FR-VO-2, FR-VO-5)", () => {
  test("starts when the storyboard is approved, with the narration and the channel's voice", async () => {
    const id = await storyboarded();
    const voice = latest(await detail(id), "voice");
    expect(voice.status).toBe("running");
    expect(voice.input).toEqual({
      language: "en",
      text: narration(worker("script/en-script") as ScriptOutput),
      voice: { source: "library", engine: "kokoro", voice: "af_heart" },
      comment: null,
      // V1-29a: no pace rule in this channel's STYLE.md; a beat per section change.
      pace: DEFAULT_PACE,
      beats: narrationBeats(worker("script/en-script") as ScriptOutput),
    });
    expect((voice.input as { beats: number[] }).beats).toHaveLength(6);

    const job = await claimFor(voice.id);
    const assetId = await upload(job);

    // Off target: too quiet, a gap left, a word outside the take.
    const off = await complete(
      job,
      take(assetId, {
        integratedLufs: -16.1,
        longestGapMs: 650,
        durationMs: 900,
      }),
      [assetId],
    );
    expect(off.statusCode).toBe(422);
    expect(
      off.json().issues.map((i: { message: string }) => i.message),
    ).toEqual([
      "the take is at -16.1 LUFS; the target is -14 ±1",
      "a gap of 650 ms is left; gaps must be ≤ 400 ms",
      'the word "aliases," (340–940 ms) is out of order or outside the take',
    ]);

    // The take must be an asset this job uploaded.
    const foreign = await complete(job, take(assetId));
    expect(foreign.statusCode).toBe(422);
    expect(foreign.json().error).toBe(
      `the output names assets the job did not upload: ${assetId}`,
    );

    expect((await complete(job, take(assetId), [assetId])).statusCode).toBe(
      200,
    );
    const done = latest(await detail(id), "voice");
    expect([done.status, done.output]).toEqual([
      "waiting_owner",
      take(assetId),
    ]);
  });

  test("an approved preview starts the final render with what it composed; the MP4 is held to TRD §8; the publish pack follows and ends the video", async () => {
    const id = await storyboarded();
    const voice = latest(await detail(id), "voice");
    const job = await claimFor(voice.id);
    const assetId = await upload(job);
    expect((await complete(job, take(assetId), [assetId])).statusCode).toBe(
      200,
    );
    expect((await approve(voice.id)).statusCode).toBe(200);
    // FR-SD-1: the preview's job gets all that the sounds are placed on.
    const plan = worker("storyboard/plan") as StoryboardOutput;
    const preview = latest(await detail(id), "preview");
    expect(preview.status).toBe("running");
    const previewJob = await claimFor(preview.id);
    expect(PreviewInput.parse(previewJob.input)).toMatchObject({
      storyboardStepVersion: 1,
      voiceStepVersion: 1,
      title: "Git aliases",
      plan: { ...plan.plan, channelId },
      script: worker("script/en-script"),
      voice: take(assetId),
      comment: null,
    });
    const effect = await upload(previewJob, "sound", "audio/flac");
    const other = await upload(previewJob, "sound", "audio/flac", "another");
    const choice = (assetId: string) => ({
      sound: "sonniss-0123456789ab",
      title: "Keyboard, one key",
      collection: "A set",
      source: "Sonniss GDC",
      licence: "Sonniss-GDC",
      credit: null,
      page: null,
      assetId,
      durationMs: 400,
      leadMs: 30,
    });
    const placed = (chosen: number | null, atMs: number) => ({
      id: `m${atMs}`,
      by: "moment",
      atMs,
      hear: "one key pressed",
      why: "The first alias",
      gainDb: -8,
      choices: [choice(effect), choice(other)],
      chosen,
    });
    const heard = {
      storyboardStepVersion: 1,
      voiceStepVersion: 1,
      sounds: [placed(1, 9_000), placed(null, 5_000), placed(0, 2_000)],
    };
    expect(
      (await complete(previewJob, heard, [effect, other])).statusCode,
    ).toBe(200);
    expect(latest(await detail(id), "preview")).toMatchObject({
      status: "waiting_owner",
      output: heard,
    });
    expect((await approve(preview.id)).statusCode).toBe(200);

    const final = latest(await detail(id), "final");
    expect(final.status).toBe("running");
    expect(final.input).toEqual({
      plan: { ...plan.plan, channelId },
      script: worker("script/en-script"),
      voice: take(assetId),
      brandKit: expect.objectContaining({ captionStyle: "pop" }),
      avatar: null,
      presenter: false,
      zone: { top: 260, bottom: 420, left: 90, right: 150 },
      visuals: [],
      // FR-SD-3: the sounds the preview played, silenced ones left out.
      sounds: [
        { assetId: effect, startMs: 1_970, durationMs: 400, gainDb: -8 },
        { assetId: other, startMs: 8_970, durationMs: 400, gainDb: -8 },
      ],
    });

    const render = await claimFor(final.id);
    const mp4 = await upload(render, "final", "video/mp4");
    const video = {
      videoAssetId: mp4,
      durationMs: 42_176,
      integratedLufs: -14,
      truePeakDb: -1.4,
    };
    const loud = await complete(
      render,
      { ...video, truePeakDb: -0.2, durationMs: 95_000 },
      [mp4],
    );
    expect(loud.statusCode).toBe(422);
    expect(
      loud.json().issues.map((i: { message: string }) => i.message),
    ).toEqual([
      "the true peak is -0.2 dBTP; at most -1",
      "the video lasts 95.0 s; TRD §8 allows 30–90 s",
    ]);
    expect((await complete(render, video, [mp4])).statusCode).toBe(200);
    expect(latest(await detail(id), "final")).toMatchObject({
      status: "waiting_owner",
      output: video,
    });

    // V1-21: the final's output describes the MP4, so it is not edited.
    const edit = await app.inject({
      method: "POST",
      url: `/api/steps/${final.id}/gate`,
      payload: { action: "edit", output: { ...video, truePeakDb: -2 } },
    });
    expect(edit.statusCode).toBe(422);
    expect(edit.json().error).toBe(
      "the final output describes files the job built; regenerate it instead",
    );
    expect((await approve(final.id)).statusCode).toBe(200);

    // FR-PP-1: the approved final starts the publish pack.
    const pack = latest(await detail(id), "publish_pack");
    expect(pack.status).toBe("running");
    expect(pack.input).toEqual({
      language: "en",
      title: "Git aliases",
      script: worker("script/en-script"),
      platforms: ["instagram", "tiktok"],
      ctaKeyword: "GIT",
      styleMd: expect.any(String),
      agentOrder: expect.any(Array),
      brandKit: expect.objectContaining({ captionStyle: "pop" }),
      zone: { top: 260, bottom: 420, left: 90, right: 150 },
      comment: null,
      credits: [],
    });
    const packJob = await claimFor(pack.id);
    const cover = await upload(packJob, "publish_pack", "image/png");
    const zipId = await upload(packJob, "publish_pack", "application/zip");
    const output = {
      coverTitle: "Stop typing git twice",
      posts: {
        instagram: { caption: "Three aliases. Comment GIT." },
        tiktok: { caption: "Comment GIT for the aliases" },
        youtube_shorts: null,
      },
      hashtags: ["#git", "#devtips", "#terminal"],
      ctaKeyword: "GIT",
      coverAssetId: cover,
      zipAssetId: zipId,
    };
    expect((await complete(packJob, output, [cover])).statusCode).toBe(422);
    const long = await complete(
      packJob,
      {
        ...output,
        posts: {
          ...output.posts,
          tiktok: { caption: `Comment GIT ${"x".repeat(2200)}` },
        },
      },
      [cover, zipId],
    );
    expect(long.statusCode).toBe(422);
    expect(
      long.json().issues.map((i: { message: string }) => i.message),
    ).toEqual([
      "the tiktok caption is 2237 characters with the hashtags; at most 2200",
    ]);
    expect((await complete(packJob, output, [cover, zipId])).statusCode).toBe(
      200,
    );
    expect(latest(await detail(id), "publish_pack")).toMatchObject({
      status: "waiting_owner",
      output,
    });
    const packEdit = await app.inject({
      method: "POST",
      url: `/api/steps/${pack.id}/gate`,
      payload: { action: "edit", output },
    });
    expect(packEdit.statusCode).toBe(422);
    expect((await approve(pack.id)).statusCode).toBe(200);
    expect((await detail(id)).status).toBe("done");
  });
});
