import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  ClaimedJob,
  narration,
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

async function claimFor(stepId: string): Promise<ClaimedJob> {
  for (let i = 0; i < 40; i += 1) {
    const r = await app.inject({
      method: "POST",
      url: "/api/worker/jobs/claim",
      headers: auth,
    });
    if (r.statusCode !== 200) continue;
    const job = ClaimedJob.parse(r.json().job);
    if (job.stepId === stepId) return job;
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
async function upload(job: ClaimedJob): Promise<string> {
  const audio = Buffer.from("RIFF....WAVEfmt a polished take");
  const created = await post("/api/worker/assets", {
    kind: "voice_take",
    bytes: audio.length,
    sha256: createHash("sha256").update(audio).digest("hex"),
    mime: "audio/wav",
    jobId: job.id,
  });
  const { assetId, uploadUrl } = created.json();
  const put = await fetch(uploadUrl, {
    method: "PUT",
    body: new Uint8Array(audio),
    headers: { "content-type": "audio/wav" },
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
    });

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
});
