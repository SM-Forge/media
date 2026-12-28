import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  ClaimedJob,
  VideoDetail,
  type FinalInput,
  type ResearchInput,
  type ScriptOutput,
  type SourceCheck,
  type StepClaimedJob,
  type StepKind,
  type StoryboardOutput,
} from "@media/schema";
import type { FastifyInstance } from "fastify";
import { expect } from "vitest";
import { placedSound, soundChoice } from "./sounds.js";
import { NEW_WORKER, thumbnailOutput } from "./thumbnail.js";

/** What a research says whose sources agree. */
export const agreeing: SourceCheck = {
  point: "Git has 100 commands.",
  verdict: "agree",
  // Two pages of the recorded brief.
  sides: [
    {
      says: "100 commands",
      source:
        "https://git-scm.com/docs/git-config#Documentation/git-config.txt-alias",
    },
    { says: "About 100", source: "https://example.org/dev-habits-survey" },
  ],
};

/** A recorded output of a real job. */
export const recorded = (path: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../../../worker/test/fixtures/${path}.json`, import.meta.url),
      "utf8",
    ),
  );

export const latest = (v: VideoDetail, kind: StepKind) =>
  v.steps.filter((s) => s.kind === kind).at(-1)!;

/** Plays the worker through its API with the recorded outputs of the real jobs. */
export function playWorker({
  app,
  token,
  channelId,
  drawn = () => undefined,
  reworded = () => undefined,
}: {
  app: () => FastifyInstance;
  token: string;
  channelId: () => string;
  /** The drawing the next storyboards carry; their previews then have a sound. */
  drawn?: () => object | undefined;
  /** What the next scripts say, instead of the recorded one. */
  reworded?: () => ScriptOutput | undefined;
}) {
  const auth = { authorization: `Bearer ${token}` };
  /** Two steps of a video can be in the queue: the job of the other one is kept for its turn. */
  const aside = new Map<string, StepClaimedJob>();
  async function claimFor(stepId: string): Promise<StepClaimedJob> {
    const kept = aside.get(stepId);
    if (kept) return kept;
    for (let i = 0; i < 40; i += 1) {
      const r = await app().inject({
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
      (await app().inject({ method: "GET", url: `/api/videos/${id}` })).json(),
    );
  }
  /** The worker's upload: an asset row, then a PUT of the bytes. */
  async function upload(job: ClaimedJob, kind: string, mime: string) {
    const bytes = Buffer.from(`${kind} ${mime} ${job.id}`);
    const created = await app().inject({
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
    const p = structuredClone(recorded("storyboard/plan")) as StoryboardOutput;
    p.plan.channelId = channelId();
    if (drawn())
      Object.assign(p.plan.scenes[1]!, { scene: "drawing@1", props: drawn() });
    return p;
  };
  /** What each job returns: the recorded outputs, with uploaded assets where the step has files. */
  async function resultFor(
    kind: StepKind,
    job: ClaimedJob,
  ): Promise<{ output: unknown; assetIds: string[] }> {
    switch (kind) {
      case "research":
        return {
          output: {
            ...(recorded("research/text-brief") as object),
            ...((job.input as ResearchInput).weighs && { sources: agreeing }),
          },
          assetIds: [],
        };
      case "script":
        return {
          output: reworded() ?? recorded("script/en-script"),
          assetIds: [],
        };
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
            words: [
              { text: "Three", startMs: 10, endMs: 340, highlight: false },
            ],
          },
          assetIds: [a],
        };
      }
      case "preview": {
        const versions = { storyboardStepVersion: 1, voiceStepVersion: 1 };
        if (!drawn()) return { output: versions, assetIds: [] };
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
            ...((job.input as FinalInput).measure && { broken: [] }),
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
    return finish(kind, await claimFor(s.id));
  }

  /** The worker is done with a job it has. */
  async function finish(
    kind: StepKind,
    job: ClaimedJob,
    /** What this result says otherwise. */
    over: object = {},
  ): Promise<string> {
    const made = await resultFor(kind, job);
    const done = await app().inject({
      method: "POST",
      url: `/api/worker/jobs/${job.id}/complete`,
      headers: auth,
      payload: { ...made, output: { ...(made.output as object), ...over } },
    });
    expect(done.statusCode, done.body.slice(0, 600)).toBe(200);
    return done.json().stepStatus as string;
  }

  return { claimFor, detail, work, finish };
}
