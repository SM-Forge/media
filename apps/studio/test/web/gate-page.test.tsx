// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ClaimedJob, narration, type ScriptOutput } from "@media/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { buildServer } from "../../src/index.js";
import { runMigrations } from "../../src/db/migrate.js";
import { step } from "../../src/db/schema.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { JobService } from "../../src/jobs/service.js";
import { AssetService } from "../../src/storage/assets.js";
import type { ObjectStore } from "../../src/storage/object-store.js";
import { createApi, type StudioApi } from "../../src/web/api.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { freshDatabase } from "../helpers/db.js";
import { freshStore } from "../helpers/storage.js";
import {
  alert,
  button,
  cleanup,
  click,
  field,
  heading,
  link,
  location,
  render,
  text,
  type,
  until,
} from "./harness.js";

// V1-18 in the browser: the owner reviews a step at its gate (FR-PL-3,
// FR-PL-7, FR-PL-8) and acts on it.

const TOKEN = "gate-page-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const brief = {
  topic: "Git aliases",
  angle: "Three aliases cover most of the 30 daily git status calls",
  facts: [
    {
      claim: "A developer runs git status about 30 times a day.",
      source: "https://example.org/survey",
    },
    {
      claim: "Three aliases cover the commands typed most often.",
      source: "https://git-scm.com/book/en/v2/Git-Basics-Git-Aliases",
    },
  ],
  avoid: [],
};

// Remotion Player measures its container.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let store: ObjectStore;
let queue: JobQueue;
let app: FastifyInstance;
let api: StudioApi;
let channelId: string;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  store = await freshStore();
  const assets = new AssetService(fresh.database.db, store);
  queue = new JobQueue(fresh.url);
  const jobs = new JobService(fresh.database.db, queue, assets);
  await jobs.start();
  app = buildServer({
    db: fresh.database.db,
    jobs,
    assets,
    workerToken: TOKEN,
    claimWaitMs: 1_000,
    claimPollMs: 100,
  });
  api = createApi(await app.listen({ port: 0, host: "127.0.0.1" }));
  channelId = (
    await api.createChannel({
      ...NEW_CHANNEL,
      slug: "gate-page",
      name: "Gate Page",
      ctaKeyword: "GATE",
    })
  ).id;
}, 60_000);
afterEach(cleanup);
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  store?.destroy();
  await fresh?.drop();
});

/** Plays the worker: claims the job of `stepId` and returns `output`, or what `make` builds from the job. */
async function work(
  stepId: string,
  output: unknown,
  make?: (job: ClaimedJob) => Promise<{ output: unknown; assetIds: string[] }>,
): Promise<void> {
  for (let i = 0; i < 40; i += 1) {
    const r = await app.inject({
      method: "POST",
      url: "/api/worker/jobs/claim",
      headers: auth,
    });
    if (r.statusCode !== 200) continue;
    const job = ClaimedJob.parse(r.json().job);
    if (!("stepId" in job) || job.stepId !== stepId) continue;
    const done = await app.inject({
      method: "POST",
      url: `/api/worker/jobs/${job.id}/complete`,
      headers: auth,
      payload: make ? await make(job) : { output, assetIds: [] },
    });
    expect(done.statusCode).toBe(200);
    return;
  }
  throw new Error(`no job for ${stepId}`);
}

const research = async (videoId: string) =>
  (await api.video(videoId)).steps.filter((s) => s.kind === "research").at(-1)!;

/** A video whose research brief waits at its gate. */
async function atGate(title: string): Promise<string> {
  const v = await api.createVideo({
    channelId,
    title,
    topic: { type: "text", text: "git aliases that save typing" },
  });
  await work((await research(v.id)).id, brief);
  return v.id;
}

test("the videos list links to the video, which shows its steps and the gate", async () => {
  const id = await atGate("Gate approve");
  await render(api, "/videos");
  await until(() => expect(link("Gate approve")).toBeTruthy());
  await click(link("Gate approve"));
  await until(() => expect(location()).toBe(`/videos/${id}`));
  await until(() => expect(heading()).toBe("Gate approve"));
  await until(() => expect(text()).toContain("Research v1: your review"));
  expect(text()).toContain("Waiting for you");
  expect(text()).toContain("Inputs");
  expect(text()).toContain("A developer runs git status about 30 times a day.");

  await click(button("Approve"));
  await until(() => expect(text()).not.toContain("your review"));
  expect((await research(id)).status).toBe("approved");
  expect(text()).toContain("Approved");
});

test("edit saves a new approved version; invalid JSON is caught first", async () => {
  const id = await atGate("Gate edit");
  await render(api, `/videos/${id}`);
  await until(() => expect(button("Edit")).toBeTruthy());
  await click(button("Edit"));
  const box = field<HTMLTextAreaElement>("output");
  await type(box, "{ not json");
  await click(button("Save edit"));
  await until(() => expect(alert()).toContain("The edit is not valid JSON."));

  // An edit that breaks the schema shows the Studio's reason.
  await type(box, JSON.stringify({ ...brief, angle: "Save 45 minutes" }));
  await click(button("Save edit"));
  await until(() =>
    expect(alert()).toContain(
      "angle: the number 45 is not in any sourced fact",
    ),
  );

  await type(box, JSON.stringify({ ...brief, avoid: ["Hype."] }));
  await click(button("Save edit"));
  await until(() => expect(text()).not.toContain("your review"));
  const latest = await research(id);
  expect([latest.version, latest.status, latest.output]).toEqual([
    2,
    "approved",
    { ...brief, avoid: ["Hype."] },
  ]);
});

test("regenerate needs a comment; the new version's gate shows what changed", async () => {
  const id = await atGate("Gate regenerate");
  await render(api, `/videos/${id}`);
  await until(() => expect(button("Regenerate")).toBeTruthy());
  await click(button("Regenerate"));
  await until(() =>
    expect(alert()).toContain("a regeneration needs a comment"),
  );

  await type(field<HTMLTextAreaElement>("comment"), "Mention beginners.");
  await click(button("Regenerate"));
  await until(() => expect(text()).toContain("Running"));
  const v2 = await research(id);
  expect([v2.version, v2.comment]).toEqual([2, "Mention beginners."]);

  await work(v2.id, { ...brief, avoid: ["Do not shame beginners."] });
  await cleanup();
  await render(api, `/videos/${id}`);
  await until(() => expect(text()).toContain("Research v2: your review"));
  await until(() => expect(text()).toContain("Changes since v1"));
  expect(text()).toContain('+     "Do not shame beginners."');
  expect(text()).toContain("Your comment for this version: Mention beginners.");
});

test("reject ends the video with its reason", async () => {
  const id = await atGate("Gate reject");
  await render(api, `/videos/${id}`);
  await until(() => expect(button("Reject video")).toBeTruthy());
  await type(field("reason"), "Off topic.");
  await click(button("Reject video"));
  await click(button("Cancel"));
  expect((await api.video(id)).status).toBe("in_progress");
  await click(button("Reject video"));
  await click(button("Yes, reject it"));
  await until(() => expect(text()).toContain("Rejected: Off topic."));
  expect(text()).not.toContain("your review");
  expect((await api.video(id)).status).toBe("rejected");
});

test("a failed step shows why and offers a retry", async () => {
  const v = await api.createVideo({
    channelId,
    title: "Gate retry",
    topic: { type: "text", text: "git aliases that save typing" },
  });
  const r1 = await research(v.id);
  await work(r1.id, brief);
  await fresh.database.db
    .update(step)
    .set({
      status: "failed",
      failure: {
        reason: "invalid_output",
        detail: "facts.0.source: a source is an http(s) URL",
      },
    })
    .where(eq(step.id, r1.id));
  await render(api, `/videos/${v.id}`);
  await until(() => expect(text()).toContain("Research v1 failed"));
  expect(text()).toContain("the output did not meet the rules");
  expect(text()).toContain("facts.0.source: a source is an http(s) URL");
  await click(button("Retry"));
  await until(() => expect(text()).not.toContain("failed after"));
  const r2 = await research(v.id);
  expect([r2.version, r2.status]).toEqual([2, "running"]);
  await work(r2.id, brief);
});

/** The worker fixture `name` (`script/en-script`, …). */
const fixture = (name: string) =>
  JSON.parse(
    // Not `new URL(…, import.meta.url)`: Vite rewrites it under jsdom.
    readFileSync(
      join(__dirname, `../../../worker/test/fixtures/${name}.json`),
      "utf8",
    ),
  );

test("at the script gate the owner picks a hook; another pick saves a new version opening with it (FR-SC-1)", async () => {
  const id = await atGate("Gate hooks");
  await api.gate((await research(id)).id, { action: "approve" });
  const script = (await api.video(id)).steps.find((s) => s.kind === "script")!;
  const output = fixture("script/en-script");
  // This channel's CTA keyword is GATE.
  output.sections.at(-1).text =
    "Comment GATE and I will send you the full list.";
  await work(script.id, output);

  await render(api, `/videos/${id}`);
  await until(() => expect(text()).toContain("Script v1: your review"));
  const radios = () => [
    ...document.querySelectorAll<HTMLInputElement>('input[name="hook"]'),
  ];
  await until(() => expect(radios()).toHaveLength(3));
  expect(radios().map((r) => r.checked)).toEqual([false, true, false]);
  expect(text()).toContain(
    "Three aliases, one minute, less typing. (a concrete promise) · recommended",
  );

  await click(radios()[0]);
  await click(button("Approve"));
  await until(() => expect(text()).not.toContain("your review"));
  const scripts = (await api.video(id)).steps.filter(
    (s) => s.kind === "script",
  );
  expect(scripts.map((s) => [s.version, s.status])).toEqual([
    [1, "waiting_owner"],
    [2, "approved"],
  ]);
  expect(scripts[1]!.output).toMatchObject({
    chosenHook: 0,
    sections: expect.arrayContaining([
      { kind: "hook", text: "Stop typing git status all day." },
    ]),
  });
});

test("the storyboard gate lists the scene requests (FR-SB-2); the voice gate plays the take (FR-VO-2)", async () => {
  const id = await atGate("Gate storyboard");
  await api.gate((await research(id)).id, { action: "approve" });
  const step = async (kind: string) =>
    (await api.video(id)).steps.find((s) => s.kind === kind)!;
  const script = fixture("script/en-script");
  script.sections.at(-1).text =
    "Comment GATE and I will send you the full list.";
  await work((await step("script")).id, script);
  await api.gate((await step("script")).id, { action: "approve" });
  const storyboard = fixture("storyboard/plan");
  storyboard.plan.channelId = channelId;
  await work((await step("storyboard")).id, storyboard);

  await render(api, `/videos/${id}`);
  await until(() => expect(text()).toContain("Storyboard v1: your review"));
  expect(text()).toContain("Scene requests");
  expect(text()).toContain(
    "Section 5: An animated git log graph that draws commits and branches as the voice names them. (closest: code-snippet@1)",
  );

  await click(button("Approve"));
  await until(() => expect(text()).not.toContain("Storyboard v1: your review"));
  // The script's words with the timings whisper.cpp gave in V1-17.
  const heard = (
    fixture("voice/whisper-en") as {
      transcription: { text: string; offsets: { from: number; to: number } }[];
    }
  ).transcription.filter((t) => /\w/.test(t.text));
  const words = narration(script as ScriptOutput)
    .split(" ")
    .map((text, i) => ({
      text,
      startMs: heard[i]!.offsets.from,
      endMs: heard[i]!.offsets.to,
      highlight: false,
    }));
  await work((await step("voice")).id, null, async (job) => {
    const audio = Buffer.from("RIFF....WAVEfmt a polished take");
    const created = await app.inject({
      method: "POST",
      url: "/api/worker/assets",
      headers: auth,
      payload: {
        kind: "voice_take",
        bytes: audio.length,
        sha256: createHash("sha256").update(audio).digest("hex"),
        mime: "audio/wav",
        jobId: job.id,
      },
    });
    const { assetId, uploadUrl } = created.json();
    await fetch(uploadUrl, { method: "PUT", body: new Uint8Array(audio) });
    const output = {
      audioAssetId: assetId,
      durationMs: 42_106,
      integratedLufs: -14.3,
      longestGapMs: 357,
      words,
    };
    return { output, assetIds: [assetId] };
  });
  await cleanup();
  await render(api, `/videos/${id}`);
  await until(() => expect(text()).toContain("Voice v1: your review"));
  expect(text()).toContain(
    "42.1 s · -14.3 LUFS (target -14 ±1) · longest gap 357 ms (at most 400) · 139 words timed",
  );
  const voice = (await step("voice")).output as { audioAssetId: string };
  await until(() =>
    expect(
      document.querySelector<HTMLAudioElement>('audio[aria-label="Voice take"]')
        ?.src,
    ).toContain(voice.audioAssetId),
  );

  // Approving the voice opens the preview gate: the Storyboard is composed
  // in the browser and plays in Remotion Player (FR-RD-1, ADR-M10).
  await click(button("Approve"));
  await until(() => expect(text()).toContain("Preview v1: your review"));
  expect((await step("preview")).output).toEqual({
    storyboardStepVersion: 1,
    voiceStepVersion: 1,
  });
  await until(() =>
    expect(text()).toContain(
      "12 scenes · 42.1 s · captions: pop · plays in your browser",
    ),
  );
  expect(alert()).toBeUndefined();
  // No agent behind a preview: nothing to edit or regenerate here.
  expect(button("Edit")).toBeFalsy();
  expect(button("Regenerate")).toBeFalsy();
  await until(() =>
    expect(
      document.querySelector(".player audio, .player video, .player div"),
    ).toBeTruthy(),
  );

  // Approving the preview starts the final render; its gate plays the MP4.
  await click(button("Approve"));
  await until(() => expect(text()).not.toContain("Preview v1: your review"));
  await work((await step("final")).id, null, async (job) => {
    const mp4 = Buffer.from("....ftyp....moov....mdat....");
    const created = await app.inject({
      method: "POST",
      url: "/api/worker/assets",
      headers: auth,
      payload: {
        kind: "final",
        bytes: mp4.length,
        sha256: createHash("sha256").update(mp4).digest("hex"),
        mime: "video/mp4",
        jobId: job.id,
      },
    });
    const { assetId, uploadUrl } = created.json();
    await fetch(uploadUrl, { method: "PUT", body: new Uint8Array(mp4) });
    const output = {
      videoAssetId: assetId,
      durationMs: 42_176,
      integratedLufs: -14,
      truePeakDb: -1.4,
    };
    return { output, assetIds: [assetId] };
  });
  await cleanup();
  await render(api, `/videos/${id}`);
  await until(() => expect(text()).toContain("Final render v1: your review"));
  expect(text()).toContain(
    "42.2 s · 1080×1920 H.264 · -14 LUFS · true peak -1.4 dBTP",
  );
  const final = (await step("final")).output as { videoAssetId: string };
  await until(() =>
    expect(
      document.querySelector<HTMLVideoElement>(
        'video[aria-label="Final video"]',
      )?.src,
    ).toContain(final.videoAssetId),
  );
  // The MP4 changes only by rendering again (V1-21).
  expect(button("Edit")).toBeFalsy();
  expect(button("Regenerate")).toBeTruthy();

  // Approving the final starts the publish pack (FR-PP-1); its gate shows
  // the cover, the two downloads and each platform's text.
  await click(button("Approve"));
  await until(() =>
    expect(text()).not.toContain("Final render v1: your review"),
  );
  const pack = {
    coverTitle: "Stop typing git twice",
    posts: {
      instagram: { caption: "Three aliases, hours saved. Comment GATE." },
      tiktok: { caption: "Comment GATE for the aliases" },
      youtube_shorts: null,
    },
    hashtags: ["#git", "#devtips", "#terminal"],
    ctaKeyword: "GATE",
  };
  await work((await step("publish_pack")).id, null, async (job) => {
    const put = async (kind: string, mime: string, body: Buffer) => {
      const created = await app.inject({
        method: "POST",
        url: "/api/worker/assets",
        headers: auth,
        payload: {
          kind,
          bytes: body.length,
          sha256: createHash("sha256").update(body).digest("hex"),
          mime,
          jobId: job.id,
        },
      });
      const { assetId, uploadUrl } = created.json();
      await fetch(uploadUrl, { method: "PUT", body: new Uint8Array(body) });
      return assetId as string;
    };
    const coverAssetId = await put(
      "publish_pack",
      "image/png",
      Buffer.from("\x89PNG a cover"),
    );
    const zipAssetId = await put(
      "publish_pack",
      "application/zip",
      Buffer.from("PK a zip"),
    );
    return {
      output: { ...pack, coverAssetId, zipAssetId },
      assetIds: [coverAssetId, zipAssetId],
    };
  });
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (t: string) => void copied.push(t) },
  });
  await cleanup();
  await render(api, `/videos/${id}`);
  await until(() => expect(text()).toContain("Publish pack v1: your review"));
  const output = (await step("publish_pack")).output as {
    coverAssetId: string;
    zipAssetId: string;
  };
  const href = (label: string) => new URL(link(label)!.getAttribute("href")!);
  await until(() => expect(link("Download the MP4")).toBeTruthy());
  expect(href("Download the MP4").pathname).toContain(final.videoAssetId);
  expect(
    href("Download the MP4").searchParams.get("response-content-disposition"),
  ).toBe('attachment; filename="gate-storyboard-final.mp4"');
  const zipLink = "Download the pack (zip: cover, texts, hashtags, CTA)";
  expect(href(zipLink).pathname).toContain(output.zipAssetId);
  expect(href(zipLink).searchParams.get("response-content-disposition")).toBe(
    'attachment; filename="gate-storyboard-publish-pack.zip"',
  );
  expect(
    document.querySelector<HTMLImageElement>('img[alt="Cover"]')?.src,
  ).toContain(output.coverAssetId);
  const caption =
    "Three aliases, hours saved. Comment GATE.\n\n#git #devtips #terminal";
  expect(text()).toContain(`Instagram caption ${caption.length} / 2200`);
  expect(text()).toContain("TikTok caption");
  expect(text()).not.toContain("YouTube Shorts");
  expect(text()).toContain(
    "Hashtags: #git #devtips #terminal · CTA keyword: GATE",
  );
  await click(button("Copy the Instagram caption")!);
  await until(() => expect(button("Copied")).toBeTruthy());
  expect(copied).toEqual([caption]);
  expect(button("Edit")).toBeFalsy();

  // Approved, the video is done and its pack stays one click away.
  await click(button("Approve"));
  await until(() => expect(text()).toContain("Done"));
  await until(() => expect(link(zipLink)).toBeTruthy());
  expect(text()).not.toContain("your review");
});

test("the Settings page switches global auto on and off (FR-PL-5)", async () => {
  await render(api, "/settings");
  await until(() => expect(heading()).toBe("Settings"));
  expect(link("Settings")?.getAttribute("aria-current")).toBe("page");
  const box = () => field("globalAuto");
  await until(() => expect(box().checked).toBe(false));
  expect(text()).toContain("Off: each step follows its own mode");
  await click(box());
  await until(() => expect(box().checked).toBe(true));
  expect((await api.settings()).globalAuto).toBe(true);
  expect(text()).toContain("A gate that is already open stays open.");
  await click(box());
  await until(() => expect(box().checked).toBe(false));
  expect((await api.settings()).globalAuto).toBe(false);
});

test("an approved step is revised from the steps table; its new version makes the later ones stale (FR-PL-4, FR-PL-6)", async () => {
  const id = await atGate("Gate revise");
  await api.gate((await research(id)).id, { action: "approve" });
  const latest = async (kind: string) =>
    (await api.video(id)).steps.filter((s) => s.kind === kind).at(-1)!;
  const script = fixture("script/en-script");
  script.sections.at(-1).text =
    "Comment GATE and I will send you the full list.";
  await work((await latest("script")).id, script);

  await render(api, `/videos/${id}`);
  await until(() => expect(text()).toContain("Script v1: your review"));
  // The gate sets the step's own mode, for its next versions.
  await type(field<HTMLSelectElement>("mode"), "auto");
  await until(async () =>
    expect((await latest("script")).modeOverride).toBe("auto"),
  );

  // Only steps with a job can be revised: the research, not the topic.
  expect(
    [...document.querySelectorAll("button")].filter(
      (b) => b.textContent === "Revise",
    ),
  ).toHaveLength(1);
  await click(button("Revise"));
  await until(() => expect(text()).toContain("Research v1: revise"));
  expect(button("Approve")).toBeFalsy();
  expect(button("Reject video")).toBeFalsy();
  await click(button("Close"));
  await until(() => expect(text()).toContain("Script v1: your review"));

  await click(button("Revise"));
  await until(() => expect(text()).toContain("Research v1: revise"));
  await type(field<HTMLTextAreaElement>("comment"), "Mention beginners.");
  await click(button("Regenerate"));
  await until(() => expect(text()).toContain("Script v1: your review"));
  const v2 = await latest("research");
  expect([v2.version, v2.status, v2.comment]).toEqual([
    2,
    "running",
    "Mention beginners.",
  ]);

  await work(v2.id, { ...brief, avoid: ["Do not shame beginners."] });
  await cleanup();
  await render(api, `/videos/${id}`);
  await until(() => expect(text()).toContain("Research v2: your review"));
  await click(button("Approve"));
  await until(() => expect(text()).toContain("Scriptv2Running"));
  const scripts = (await api.video(id)).steps.filter(
    (s) => s.kind === "script",
  );
  expect(
    scripts.map((s) => [s.version, s.status, s.stale, s.modeOverride]),
  ).toEqual([
    [1, "stale", true, "auto"],
    [2, "running", false, "auto"],
  ]);
  expect(scripts[1]!.input).toMatchObject({
    brief: { ...brief, avoid: ["Do not shame beginners."] },
  });
});
