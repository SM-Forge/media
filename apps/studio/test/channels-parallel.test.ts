import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  ClaimedJob,
  FinalInput,
  generateLook,
  PublishPackInput,
  ScriptInput,
  StoryboardInput,
  VideoDetail,
  VoiceInput,
  type ActiveJob,
  type ChannelInput,
  type StepClaimedJob,
  type ScriptOutput,
  type StepKind,
  type StoryboardOutput,
} from "@media/schema";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { buildServer } from "../src/index.js";
import { runMigrations } from "../src/db/migrate.js";
import { asset, channel } from "../src/db/schema.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { AssetService } from "../src/storage/assets.js";
import type { ObjectStore } from "../src/storage/object-store.js";
import { thumbnailOutput, NEW_WORKER } from "./helpers/thumbnail.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import { freshStore } from "./helpers/storage.js";

// V11-03 (PRD §7, v1.1: several channels in use): two channels that differ
// in every setting the pipeline reads make videos at the same time, in
// global auto. The worker takes their jobs in the order the queue gives
// them, a video finished before the next one starts (V12-41); each job carries
// its own channel's settings, and each upload lands on its own video.

const TOKEN = "parallel-token";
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

/** An English channel: a stock voice, bottom captions, no avatar. */
const EN: Partial<ChannelInput> = {
  slug: "shell-en",
  name: "Shell EN",
  language: "en",
  platforms: ["instagram", "tiktok"],
  ctaKeyword: "SHELL",
  styleMd: "Pace: 195–230 words per minute.\n",
};
/** A French channel: the owner's clone, headline captions, a presenter on screen. */
const FR_SAMPLE = "6f1c1b7e-0000-4000-8000-0000000000f1";
const frBrand = () => {
  const brand = channelInput().brandKit!;
  return {
    ...brand,
    captionStyle: "headline",
    palette: { ...brand.palette, accent: "#ff7a59" },
  };
};
const FR: Partial<ChannelInput> = {
  slug: "code-fr",
  name: "Code FR",
  language: "fr",
  platforms: ["youtube_shorts"],
  ctaKeyword: "CODE",
  voice: {
    source: "clone",
    engine: "chatterbox",
    sampleAssetIds: [FR_SAMPLE],
  },
  agentOrder: ["codex-cli"],
};

const ids: Record<"en" | "fr", string> = { en: "", fr: "" };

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
  const brand = frBrand();
  for (const [key, over] of [
    ["en", EN],
    ["fr", FR],
  ] as const) {
    const [c] = await fresh.database.db
      .insert(channel)
      .values({
        ...channelInput(),
        ...over,
        ...(key === "fr"
          ? {
              brandKit: brand,
              avatar: {
                seed: "code-fr",
                look: generateLook("code-fr", brand.palette),
                presence: "always",
              },
            }
          : {}),
      })
      .returning({ id: channel.id });
    ids[key] = c!.id;
  }
  await app.inject({
    method: "PUT",
    url: "/api/settings",
    payload: { globalAuto: true },
  });
}, 60_000);
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  store?.destroy();
  await fresh?.drop();
});

async function detail(id: string): Promise<VideoDetail> {
  return VideoDetail.parse(
    (await app.inject({ method: "GET", url: `/api/videos/${id}` })).json(),
  );
}

async function newVideo(channelId: string, title: string): Promise<string> {
  const r = await app.inject({
    method: "POST",
    url: "/api/videos",
    payload: {
      channelId,
      title,
      topic: { type: "text", text: "git aliases that save typing" },
    },
  });
  expect(r.statusCode).toBe(201);
  return r.json().id as string;
}

interface Taken {
  name: string;
  kind: StepKind;
  job: StepClaimedJob;
}

/** The next job the queue gives the worker, and which of `videos` it is for. */
async function next(videos: Record<string, string>): Promise<Taken> {
  for (let i = 0; i < 10; i += 1) {
    const r = await app.inject({
      method: "POST",
      url: "/api/worker/jobs/claim",
      headers: auth,
      payload: { worker: NEW_WORKER },
    });
    if (r.statusCode !== 200) continue;
    const job = ClaimedJob.parse(r.json().job);
    if (!("stepId" in job)) continue;
    for (const [name, id] of Object.entries(videos)) {
      const s = (await detail(id)).steps.find((x) => x.id === job.stepId);
      if (s) return { name, kind: s.kind, job };
    }
    throw new Error(`step ${job.stepId} belongs to none of the videos`);
  }
  throw new Error("the queue is empty");
}

async function finish({ name, kind, job }: Taken): Promise<void> {
  const done = await app.inject({
    method: "POST",
    url: `/api/worker/jobs/${job.id}/complete`,
    headers: auth,
    payload: await resultFor(kind, job),
  });
  expect(done.statusCode, `${name}:${kind} ${done.body}`).toBe(200);
}

async function upload(job: ClaimedJob, kind: string, mime: string) {
  const bytes = Buffer.from(`${kind} ${mime} ${job.id}`);
  const created = await app.inject({
    method: "POST",
    url: "/api/worker/assets",
    headers: auth,
    payload: {
      kind,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      mime,
      jobId: job.id,
    },
  });
  const { assetId, uploadUrl } = created.json();
  await fetch(uploadUrl, { method: "PUT", body: new Uint8Array(bytes) });
  return assetId as string;
}

/** The recorded outputs; the storyboard follows its own channel's input, as the agent must. */
async function resultFor(kind: StepKind, job: StepClaimedJob) {
  switch (kind) {
    case "research":
      return { output: worker("research/text-brief"), assetIds: [] };
    case "script": {
      // In the channel's language; the English one ends with a question, the
      // French one offers something for its keyword.
      const { ctaKeyword, language } = ScriptInput.parse(job.input);
      const output = structuredClone(
        worker(`script/${language}-script`),
      ) as ScriptOutput;
      const last = output.sections.at(-1)!;
      if (language === "fr") last.text = last.text.replace("GIT", ctaKeyword);
      else {
        output.ending = "vote";
        last.text = "Which one would save you the most typing?";
      }
      return { output, assetIds: [] };
    }
    case "storyboard": {
      const input = StoryboardInput.parse(job.input);
      const p = structuredClone(worker("storyboard/plan")) as StoryboardOutput;
      p.plan.channelId = input.channelId;
      p.plan.language = input.language;
      p.plan.captions.style = input.captionStyle;
      // V11-02f: with a presenter on screen, each scene gives its pose.
      if (input.presenter)
        for (const s of p.plan.scenes)
          s.presenter = { pose: "point-content", expression: "smile" };
      return { output: p, assetIds: [] };
    }
    case "voice": {
      const a = await upload(job, "voice_take", "audio/wav");
      return {
        output: {
          audioAssetId: a,
          durationMs: 42_106,
          integratedLufs: -14.3,
          longestGapMs: 357,
          words: [{ text: "Trois", startMs: 10, endMs: 340, highlight: false }],
        },
        assetIds: [a],
      };
    }
    case "preview":
      return {
        output: { storyboardStepVersion: 1, voiceStepVersion: 1 },
        assetIds: [],
      };
    case "thumbnail": {
      const png = await upload(job, "thumbnail", "image/png");
      const jpeg = await upload(job, "thumbnail_jpeg", "image/jpeg");
      return { output: thumbnailOutput(png, jpeg), assetIds: [png, jpeg] };
    }
    case "final": {
      const a = await upload(job, "final", "video/mp4");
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
    }
    default: {
      const input = PublishPackInput.parse(job.input);
      const cover = await upload(job, "publish_pack", "image/png");
      const zip = await upload(job, "publish_pack", "application/zip");
      return {
        output: {
          coverTitle: "Deux lettres",
          posts: {
            instagram: input.platforms.includes("instagram")
              ? { caption: `Comment ${input.ctaKeyword}.` }
              : null,
            tiktok: input.platforms.includes("tiktok")
              ? { caption: `Comment ${input.ctaKeyword}` }
              : null,
            youtube_shorts: input.platforms.includes("youtube_shorts")
              ? {
                  title: "Deux lettres au lieu de six",
                  description: `Commente ${input.ctaKeyword}`,
                }
              : null,
          },
          hashtags: ["#git", "#devtips", "#terminal"],
          ctaKeyword: input.ctaKeyword,
          coverAssetId: cover,
          zipAssetId: zip,
        },
        assetIds: [cover, zip],
      };
    }
  }
}

/** Every step a worker does, in the order of its one queue: of the two that follow the script, the later one first. */
const STEPS = [
  "research",
  "script",
  "voice",
  "storyboard",
  "preview",
  // The film goes first.
  "final",
  "thumbnail",
  "publish_pack",
] as const;

describe("several channels at once (V11-03)", () => {
  test("two channels' videos, one finished before the next, each with its own settings", async () => {
    const video = {
      en: await newVideo(ids.en, "Video en"),
      fr: await newVideo(ids.fr, "Video fr"),
    };
    const order: string[] = [];
    const inputs: Record<string, Record<string, unknown>> = {};
    for (let i = 0; i < 2 * STEPS.length; i += 1) {
      const taken = await next(video);
      const key = `${taken.name}:${taken.kind}`;
      order.push(key);
      inputs[key] = taken.job.input as Record<string, unknown>;
      await finish(taken);
    }
    for (const key of ["en", "fr"] as const)
      expect((await detail(video[key])).status).toBe("done");
    expect(order).toEqual(
      ["en", "fr"].flatMap((key) => STEPS.map((kind) => `${key}:${kind}`)),
    );

    // Each job carries its own channel's settings.
    for (const key of ["en", "fr"] as const)
      expect(inputs[`${key}:research`]).toMatchObject({
        language: key,
      });
    expect(ScriptInput.parse(inputs["en:script"]).ctaKeyword).toBe("SHELL");
    expect(ScriptInput.parse(inputs["fr:script"]).ctaKeyword).toBe("CODE");
    // FR-SC-5: the texts get the keyword only from a script that asks for it.
    expect(PublishPackInput.parse(inputs["en:publish_pack"]).ctaKeyword).toBe(
      null,
    );
    expect(PublishPackInput.parse(inputs["fr:publish_pack"]).ctaKeyword).toBe(
      "CODE",
    );
    const sbEn = StoryboardInput.parse(inputs["en:storyboard"]);
    const sbFr = StoryboardInput.parse(inputs["fr:storyboard"]);
    expect(sbEn).toMatchObject({
      channelId: ids.en,
      language: "en",
      captionStyle: "pop",
      avatar: false,
      presenter: false,
      agentOrder: ["claude-cli", "codex-cli"],
    });
    expect(sbFr).toMatchObject({
      channelId: ids.fr,
      language: "fr",
      captionStyle: "headline",
      avatar: true,
      presenter: true,
      agentOrder: ["codex-cli"],
    });
    const voiceEn = VoiceInput.parse(inputs["en:voice"]);
    const voiceFr = VoiceInput.parse(inputs["fr:voice"]);
    expect(voiceEn.voice).toEqual(channelInput().voice);
    expect(voiceEn.pace).toEqual({ minWpm: 195, maxWpm: 230 });
    expect(voiceEn.lipSync).toBeUndefined();
    expect(voiceFr).toMatchObject({
      language: "fr",
      voice: FR.voice,
      lipSync: true,
    });
    const finalEn = FinalInput.parse(inputs["en:final"]);
    const finalFr = FinalInput.parse(inputs["fr:final"]);
    expect(finalEn).toMatchObject({ avatar: null, presenter: false });
    expect(finalEn.plan.channelId).toBe(ids.en);
    expect(finalFr.presenter).toBe(true);
    expect(finalFr.avatar).not.toBeNull();
    expect(finalFr.brandKit.palette.accent).toBe("#ff7a59");
    expect(finalEn.brandKit.palette.accent).toBe(
      channelInput().brandKit!.palette.accent,
    );
    expect(PublishPackInput.parse(inputs["fr:publish_pack"])).toMatchObject({
      language: "fr",
      ctaKeyword: "CODE",
      platforms: ["youtube_shorts"],
    });

    // Each upload belongs to its own video and channel.
    const rows = await fresh.database.db.select().from(asset);
    for (const key of ["en", "fr"] as const) {
      const mine = rows.filter((a) => a.videoId === video[key]);
      expect(mine.map((a) => a.kind).sort()).toEqual([
        "final",
        "publish_pack",
        "publish_pack",
        "thumbnail",
        "thumbnail_jpeg",
        "voice_take",
      ]);
      expect(mine.every((a) => a.channelId === ids[key])).toBe(true);
    }
  });

  test("three videos on auto: the first reaches its last step before the second's script (V12-41)", async () => {
    const videos = {
      first: await newVideo(ids.en, "First"),
      second: await newVideo(ids.en, "Second"),
      third: await newVideo(ids.en, "Third"),
    };
    const order: string[] = [];
    for (let i = 0; i < 3 * STEPS.length; i += 1) {
      const taken = await next(videos);
      order.push(`${taken.name}:${taken.kind}`);
      await finish(taken);
    }
    expect(order.indexOf("first:publish_pack")).toBeLessThan(
      order.indexOf("second:script"),
    );
    expect(order.indexOf("second:publish_pack")).toBeLessThan(
      order.indexOf("third:script"),
    );
  });

  test("a video that waits at a gate does not hold back the others (V12-41)", async () => {
    const auto = (globalAuto: boolean) =>
      app.inject({
        method: "PUT",
        url: "/api/settings",
        payload: { globalAuto },
      });
    await auto(false);
    try {
      const videos = {
        first: await newVideo(ids.en, "At a gate"),
        second: await newVideo(ids.en, "Behind it"),
        third: await newVideo(ids.en, "Last"),
      };
      const research = await next(videos);
      expect(research).toMatchObject({ name: "first", kind: "research" });
      await finish(research);
      expect(await next(videos)).toMatchObject({
        name: "second",
        kind: "research",
      });
      // Once approved, it goes on before a video that has not started.
      const approved = await app.inject({
        method: "POST",
        url: `/api/steps/${research.job.stepId}/gate`,
        payload: { action: "approve" },
      });
      expect(approved.statusCode, approved.body).toBe(200);
      const { jobs } = (
        await app.inject({ method: "GET", url: "/api/status" })
      ).json();
      expect(
        jobs
          .filter((j: ActiveJob) => j.state === "queued")
          .map((j: ActiveJob) => [j.videoTitle, j.kind]),
      ).toEqual([
        ["At a gate", "script"],
        ["Last", "research"],
      ]);
      expect(await next(videos)).toMatchObject({
        name: "first",
        kind: "script",
      });
    } finally {
      await auto(true);
    }
  });
});
