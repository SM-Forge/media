import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  ClaimedJob,
  DEFAULT_AGENT_CHOICES,
  type StepClaimedJob,
  narration,
  VideoDetail,
  type ScriptOutput,
  type StepKind,
  type StoryboardOutput,
} from "@media/schema";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { buildServer } from "../src/index.js";
import { runMigrations } from "../src/db/migrate.js";
import { channel } from "../src/db/schema.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import type { PipelineEvent } from "../src/notify/notifications.js";
import { AssetService } from "../src/storage/assets.js";
import type { ObjectStore } from "../src/storage/object-store.js";
import { thumbnailOutput, NEW_WORKER } from "./helpers/thumbnail.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import { placedSound, soundChoice } from "./helpers/sounds.js";
import { freshStore } from "./helpers/storage.js";

// V1-22 (PRD FR-PL-4…6): global auto runs a video through the publish pack
// with no gate; a revised step makes the later steps stale, and they run
// again from it, on their own in auto mode. The worker is played through
// its API with the recorded outputs of the real jobs.

const TOKEN = "auto-token";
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
/** FR-NT-1: what the owner would be told. */
const events: PipelineEvent[] = [];
const eventsFor = (videoId: string) =>
  events.filter((e) => "videoId" in e && e.videoId === videoId);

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
  jobs.onEvent((e) => events.push(e));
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
afterEach(async () => {
  drawn = undefined;
  reworded = undefined;
  await app.inject({
    method: "PUT",
    url: "/api/settings",
    payload: { globalAuto: false },
  });
});
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  store?.destroy();
  await fresh?.drop();
});

/** Two steps of a video can be in the queue: the job of the other one is kept for its turn. */
const aside = new Map<string, StepClaimedJob>();
async function claimFor(stepId: string): Promise<StepClaimedJob> {
  const kept = aside.get(stepId);
  if (kept) return kept;
  for (let i = 0; i < 40; i += 1) {
    const r = await app.inject({
      method: "POST",
      url: "/api/worker/jobs/claim",
      headers: auth,
      payload: { worker: NEW_WORKER },
    });
    if (r.statusCode !== 200) continue;
    const job = ClaimedJob.parse(r.json().job);
    if (!("stepId" in job)) continue;
    if (job.stepId === stepId) return job;
    aside.set(job.stepId, job);
  }
  throw new Error(`no job for step ${stepId}`);
}
async function detail(id: string): Promise<VideoDetail> {
  return VideoDetail.parse(
    (await app.inject({ method: "GET", url: `/api/videos/${id}` })).json(),
  );
}
const latest = (v: VideoDetail, kind: StepKind) =>
  v.steps.filter((s) => s.kind === kind).at(-1)!;
const gate = (stepId: string, payload: object) =>
  app.inject({ method: "POST", url: `/api/steps/${stepId}/gate`, payload });
const setMode = (videoId: string, kind: string, mode: string | null) =>
  app.inject({
    method: "PUT",
    url: `/api/videos/${videoId}/modes/${kind}`,
    payload: { mode },
  });

/** The worker's upload: an asset row, then a PUT of the bytes. */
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

const plan = () => {
  const p = structuredClone(worker("storyboard/plan")) as StoryboardOutput;
  p.plan.channelId = channelId;
  if (drawn)
    Object.assign(p.plan.scenes[1]!, { scene: "drawing@1", props: drawn });
  return p;
};
/** The drawing the next storyboards carry; their previews then have a sound. */
let drawn: object | undefined;
/** What the next scripts say, instead of the recorded one. */
let reworded: ScriptOutput | undefined;

/** What each job returns: the recorded outputs, with uploaded assets where the step has files. */
async function resultFor(
  kind: StepKind,
  job: ClaimedJob,
): Promise<{ output: unknown; assetIds: string[] }> {
  switch (kind) {
    case "research":
      return { output: worker("research/text-brief"), assetIds: [] };
    case "script":
      return { output: reworded ?? worker("script/en-script"), assetIds: [] };
    case "storyboard":
      return { output: plan(), assetIds: [] };
    case "voice": {
      const a = await upload(job, "voice_take", "audio/wav");
      return {
        output: {
          audioAssetId: a,
          durationMs: 42_106,
          integratedLufs: -14.3,
          longestGapMs: 357,
          words: [{ text: "Three", startMs: 10, endMs: 340, highlight: false }],
        },
        assetIds: [a],
      };
    }
    case "preview": {
      const versions = { storyboardStepVersion: 1, voiceStepVersion: 1 };
      if (!drawn) return { output: versions, assetIds: [] };
      const a = await upload(job, "sound", "audio/flac");
      const sounds = [
        placedSound("m1", [
          soundChoice("cc0-door", {
            ...{ assetId: a, licence: "CC-BY-4.0", credit: "Ann Foley" },
          }),
        ]),
      ];
      return { output: { ...versions, sounds }, assetIds: [a] };
    }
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
        },
        assetIds: [a],
      };
    }
    default: {
      const cover = await upload(job, "publish_pack", "image/png");
      const zip = await upload(job, "publish_pack", "application/zip");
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
          coverAssetId: cover,
          zipAssetId: zip,
        },
        assetIds: [cover, zip],
      };
    }
  }
}

/** Plays the worker for the latest version of `kind`; returns the step status the Studio answered. */
async function work(id: string, kind: StepKind): Promise<string> {
  const s = latest(await detail(id), kind);
  expect(s.status).toBe("running");
  const job = await claimFor(s.id);
  const done = await app.inject({
    method: "POST",
    url: `/api/worker/jobs/${job.id}/complete`,
    headers: auth,
    payload: await resultFor(kind, job),
  });
  expect(done.statusCode, done.body.slice(0, 600)).toBe(200);
  return done.json().stepStatus as string;
}

async function newVideo(title: string, startAt?: string): Promise<string> {
  const r = await app.inject({
    method: "POST",
    url: "/api/videos",
    payload: {
      channelId,
      title,
      topic: { type: "text", text: "git aliases that save typing" },
      ...(startAt && { startAt }),
    },
  });
  expect(r.statusCode).toBe(201);
  return r.json().id as string;
}

/** Manual mode, up to the voice gate: research, script and storyboard approved. */
async function atVoiceGate(title: string): Promise<string> {
  const id = await newVideo(title);
  for (const kind of ["research", "script", "storyboard"] as const) {
    expect(await work(id, kind)).toBe("waiting_owner");
    expect(
      (await gate(latest(await detail(id), kind).id, { action: "approve" }))
        .statusCode,
    ).toBe(200);
  }
  expect(await work(id, "voice")).toBe("waiting_owner");
  return id;
}

const statuses = (v: VideoDetail) =>
  v.steps.map((s) => `${s.kind}@${s.version}:${s.status}`);

describe("global auto (FR-PL-5)", () => {
  test("the Settings API switches it on and off", async () => {
    const get = async () =>
      (await app.inject({ method: "GET", url: "/api/settings" })).json();
    expect(await get()).toEqual({
      globalAuto: false,
      ttlDays: { "14d": 14, "60d": 60 },
      telegramChatRef: null,
      postReminders: true,
      agents: DEFAULT_AGENT_CHOICES,
    });
    const on = await app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { globalAuto: true },
    });
    expect(on.json().globalAuto).toBe(true);
    expect((await get()).globalAuto).toBe(true);
    for (const payload of [{}, { globalAuto: "yes" }, { ttlDays: {} }])
      expect(
        (await app.inject({ method: "PUT", url: "/api/settings", payload }))
          .statusCode,
      ).toBe(422);
  });

  test("a global-auto run reaches the publish pack with no gate", async () => {
    await app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { globalAuto: true },
    });
    const id = await newVideo("Auto run");
    for (const kind of [
      "research",
      "script",
      "storyboard",
      "voice",
      "preview",
      "thumbnail",
      "final",
      "publish_pack",
    ] as const) {
      expect(await work(id, kind)).toBe("approved");
      const v = await detail(id);
      expect(v.steps.some((s) => s.status === "waiting_owner")).toBe(false);
    }
    const v = await detail(id);
    expect(v.status).toBe("done");
    expect(statuses(v)).toEqual([
      "topic@1:approved",
      "research@1:approved",
      "script@1:approved",
      "storyboard@1:approved",
      "voice@1:approved",
      "preview@1:approved",
      "thumbnail@1:approved",
      "final@1:approved",
      "publish_pack@1:approved",
    ]);
    // FR-NT-1: no gate to announce, one "done" message.
    expect(eventsFor(id)).toEqual([{ type: "done", videoId: id }]);
    // FR-PL-8: the agent's choices are on record with no one at a gate.
    expect(latest(v, "script").output).toMatchObject({
      rationale: expect.any(String),
    });
  });
});

test("the drawings and the sounds of a finished video join the library (FR-SB-6, FR-SD-4)", async () => {
  await app.inject({
    method: "PUT",
    url: "/api/settings",
    payload: { globalAuto: true },
  });
  const { answers } = worker("drawing/clock") as { answers: object[] };
  // Its words are another script's: here, everything keeps to the time.
  const drawing = JSON.parse(
    JSON.stringify(answers[1]).replace(/"on":"[^"]*"/g, '"on":null'),
  ) as object;
  const props = { brief: "A clock", instead: null, drawing };
  drawn = props;
  const id = await newVideo("With a drawing");
  const drawings = async () =>
    (
      await app.inject({
        method: "GET",
        url: `/api/library?channelId=${channelId}&kind=drawing`,
      })
    ).json() as object[];
  for (const kind of [
    "research",
    "script",
    "storyboard",
    "voice",
    "preview",
  ] as const)
    await work(id, kind);
  const sounds = async () =>
    (
      await app.inject({ method: "GET", url: "/api/library?kind=sfx" })
    ).json() as object[];
  // Not before the video itself is approved.
  expect(await drawings()).toEqual([]);
  expect(await sounds()).toEqual([]);
  await work(id, "final");
  drawn = undefined;
  expect(await drawings()).toMatchObject([
    {
      scope: "channel",
      channelId,
      key: `drawing-${id.slice(0, 8)}-s2`,
      version: 1,
      licence: "own",
      source: "agent",
      meta: { video: "With a drawing", scene: "drawing@1", props },
    },
  ]);
  expect(await sounds()).toMatchObject([
    {
      scope: "global",
      key: "cc0-door",
      licence: "CC-BY-4.0",
      meta: { heardAs: ["a door shuts"], banned: false },
    },
  ]);
  await work(id, "thumbnail");
  // Its posts name who made the sound, as its licence asks (FR-SD-5).
  expect(latest(await detail(id), "publish_pack").input).toMatchObject({
    credits: ["Sound: “Title of cc0-door”, Ann Foley, CC BY 4.0"],
  });
  // What comes after the video adds nothing.
  await work(id, "publish_pack");
  expect(await drawings()).toHaveLength(1);
});

describe("a video that was set to start at an hour (FR-PL-12)", () => {
  test.each([false, true])(
    "runs on its own up to its final, which waits (global auto: %s)",
    async (globalAuto) => {
      await app.inject({
        method: "PUT",
        url: "/api/settings",
        payload: { globalAuto },
      });
      const id = await newVideo(
        `Tonight, ${globalAuto}`,
        new Date(Date.now() + 3_600_000).toISOString(),
      );
      const started = await app.inject({
        method: "POST",
        url: `/api/videos/${id}/start`,
      });
      expect(started.statusCode).toBe(200);
      for (const kind of [
        "research",
        "script",
        "storyboard",
        "voice",
        "preview",
      ] as const)
        expect(await work(id, kind)).toBe("approved");
      expect(await work(id, "final")).toBe("waiting_owner");
      expect(eventsFor(id)).toContainEqual({
        type: "gate",
        videoId: id,
        kind: "final",
      });
    },
  );

  test("its modes change as any other: here the final passes by itself", async () => {
    const id = await newVideo(
      "Tonight, all auto",
      new Date(Date.now() + 3_600_000).toISOString(),
    );
    expect((await setMode(id, "final", "auto")).statusCode).toBe(200);
    expect((await setMode(id, "script", "manual")).statusCode).toBe(200);
    await app.inject({ method: "POST", url: `/api/videos/${id}/start` });
    await work(id, "research");
    expect(await work(id, "script")).toBe("waiting_owner");
    await gate(latest(await detail(id), "script").id, { action: "approve" });
    for (const kind of ["storyboard", "voice", "preview", "final"] as const)
      expect(await work(id, kind)).toBe("approved");
  });
});

describe("modes and stale steps (FR-PL-4, FR-PL-6)", () => {
  test("manual mode announces each gate, the preview included (FR-NT-1)", async () => {
    const id = await atVoiceGate("Announced gates");
    expect(
      (await gate(latest(await detail(id), "voice").id, { action: "approve" }))
        .statusCode,
    ).toBe(200);
    expect(await work(id, "preview")).toBe("waiting_owner");
    expect(eventsFor(id)).toEqual(
      (["research", "script", "storyboard", "voice", "preview"] as const).map(
        (kind) => ({ type: "gate", videoId: id, kind }),
      ),
    );
  });

  test("revising an approved step makes the later ones stale; they run again from its new version", async () => {
    const id = await atVoiceGate("Revise by edit");
    const script = latest(await detail(id), "script");
    const edited = structuredClone(script.output) as ScriptOutput;
    edited.sections[1]!.text = `${edited.sections[1]!.text} Really.`;
    expect(
      (await gate(script.id, { action: "edit", output: edited })).statusCode,
    ).toBe(200);

    let v = await detail(id);
    expect(statuses(v)).toEqual([
      "topic@1:approved",
      "research@1:approved",
      "script@1:approved",
      "script@2:approved",
      "storyboard@1:stale",
      "storyboard@2:running",
      "voice@1:stale",
      "voice@2:running",
      "thumbnail@1:stale",
    ]);
    expect(latest(v, "storyboard").input).toMatchObject({ script: edited });
    // Manual: the re-run stops at its gate; the voice does not wait for it.
    expect(await work(id, "storyboard")).toBe("waiting_owner");
    expect(
      (
        await gate(latest(await detail(id), "storyboard").id, {
          action: "approve",
        })
      ).statusCode,
    ).toBe(200);
    v = await detail(id);
    expect(latest(v, "voice")).toMatchObject({ version: 2, status: "running" });
    expect(latest(v, "voice").input).toMatchObject({ text: narration(edited) });
  });

  test("a regenerated approved step in a stale chain re-runs on its own where the mode is auto", async () => {
    const id = await atVoiceGate("Revise by regenerate");
    let v = await detail(id);
    // The storyboard's own mode, carried to its next versions.
    expect((await setMode(id, "storyboard", "auto")).json().modes).toEqual({
      storyboard: "auto",
    });

    const script = latest(v, "script");
    expect(
      (await gate(script.id, { action: "regenerate", comment: "Shorter" }))
        .statusCode,
    ).toBe(200);
    v = await detail(id);
    expect(latest(v, "script")).toMatchObject({
      version: 2,
      status: "running",
      comment: "Shorter",
      input: expect.objectContaining({
        comment: expect.stringMatching(/^Shorter\n\nYour previous version/),
      }),
    });
    // Until the new script is approved, the later steps keep their state.
    expect(latest(v, "storyboard").status).toBe("approved");
    expect(latest(v, "voice").status).toBe("waiting_owner");

    reworded = structuredClone(script.output) as ScriptOutput;
    reworded.sections[1]!.text += " Really.";
    expect(await work(id, "script")).toBe("waiting_owner");
    expect(
      (await gate(latest(await detail(id), "script").id, { action: "approve" }))
        .statusCode,
    ).toBe(200);
    // Auto (its own mode): the stale storyboard runs and passes with no gate.
    expect(await work(id, "storyboard")).toBe("approved");
    // Manual (the channel default): the stale voice runs and stops at its gate.
    expect(await work(id, "voice")).toBe("waiting_owner");
    expect(statuses(await detail(id)).slice(2)).toEqual([
      "script@1:approved",
      "script@2:approved",
      "storyboard@1:stale",
      "storyboard@2:approved",
      "voice@1:stale",
      "voice@2:waiting_owner",
      "thumbnail@1:stale",
      "thumbnail@2:running",
    ]);
  });

  test("what cannot be revised, and bad modes", async () => {
    const id = await atVoiceGate("Refusals");
    const v = await detail(id);
    const script = latest(v, "script");
    const topic = latest(v, "topic");
    expect((await gate(script.id, { action: "approve" })).statusCode).toBe(409);
    expect(
      (await gate(script.id, { action: "reject", reason: null })).statusCode,
    ).toBe(409);
    expect(
      (await gate(topic.id, { action: "regenerate", comment: "again" }))
        .statusCode,
    ).toBe(422);
    expect((await setMode(v.id, "script", "sometimes")).statusCode).toBe(422);
    expect((await setMode(v.id, "script", null)).statusCode).toBe(200);

    // A done video is not revised.
    const r = await gate(latest(v, "voice").id, {
      action: "reject",
      reason: "enough",
    });
    expect(r.statusCode).toBe(200);
    expect(
      (await gate(script.id, { action: "regenerate", comment: "late" }))
        .statusCode,
    ).toBe(409);
    expect((await setMode(v.id, "script", "auto")).statusCode).toBe(409);
  });
});
