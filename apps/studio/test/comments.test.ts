import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  ClaimedJob,
  StoryboardInput,
  VideoDetail,
  type StepKind,
} from "@media/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { buildServer } from "../src/index.js";
import { runMigrations } from "../src/db/migrate.js";
import { channel, step, video, videoComment } from "../src/db/schema.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

// V12-06b (PRD FR-PL-9): comments at a time of the preview or the final; a
// revision sends every open one, with its timecode, to the agent.
const TOKEN = "comments-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const worker = (path: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../worker/test/fixtures/${path}.json`, import.meta.url),
      "utf8",
    ),
  );

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let app: FastifyInstance;
let channelId: string;
const db = () => fresh.database.db;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url);
  const jobs = new JobService(db(), queue);
  await jobs.start();
  app = buildServer({
    db: db(),
    jobs,
    workerToken: TOKEN,
    claimWaitMs: 1_500,
    claimPollMs: 100,
  });
  const [c] = await db()
    .insert(channel)
    .values(channelInput())
    .returning({ id: channel.id });
  channelId = c!.id;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

const send = async (
  method: "POST" | "PATCH" | "DELETE",
  url: string,
  payload?: object,
) => app.inject({ method, url, ...(payload ? { payload } : {}) });
async function detail(id: string): Promise<VideoDetail> {
  return VideoDetail.parse(
    (await app.inject({ method: "GET", url: `/api/videos/${id}` })).json(),
  );
}
const latest = (v: VideoDetail, kind: StepKind) =>
  v.steps.filter((s) => s.kind === kind).at(-1)!;

/** Plays the worker: the job of `stepId`. */
async function claimFor(stepId: string): Promise<ClaimedJob> {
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

/** A video whose preview waits at its gate. */
async function previewed(): Promise<{ id: string; preview: string }> {
  const [v] = await db()
    .insert(video)
    .values({
      channelId,
      title: "Git aliases",
      topic: { type: "text", text: "git aliases that save typing" },
    })
    .returning({ id: video.id });
  const script = worker("script/en-script");
  const brief = worker("research/text-brief");
  const plan = worker("storyboard/plan");
  plan.plan.channelId = channelId;
  const agentOrder = ["claude-cli"];
  const about = { language: "en", agentOrder, styleMd: "", comment: null };
  const rows: [StepKind, unknown, unknown][] = [
    ["topic", {}, { title: "Git aliases", topic: { type: "text", text: "x" } }],
    [
      "research",
      { language: "en", agentOrder, title: "Git aliases", comment: null },
      brief,
    ],
    [
      "script",
      { ...about, title: "Git aliases", brief, ctaKeyword: "GIT" },
      script,
    ],
    ["storyboard", { ...about, channelId, script, captionStyle: "pop" }, plan],
    ["voice", { text: "x", comment: null }, {}],
    ["preview", {}, { storyboardStepVersion: 1, voiceStepVersion: 1 }],
  ];
  await db()
    .insert(step)
    .values(
      rows.map(([kind, input, output]) => ({
        videoId: v!.id,
        kind,
        version: 1,
        status:
          kind === "preview"
            ? ("waiting_owner" as const)
            : ("approved" as const),
        input,
        output,
      })),
    );
  return { id: v!.id, preview: latest(await detail(v!.id), "preview").id };
}

const context = { scene: "terminal@1", words: "three aliases cover" };
const comment = async (stepId: string, atMs: number, text: string) => {
  const r = await send("POST", `/api/steps/${stepId}/comments`, {
    atMs,
    text,
    context,
  });
  expect(r.statusCode).toBe(201);
  return VideoDetail.parse(r.json()).comments.find(
    (c) => c.text === text.trim(),
  )!;
};

describe("timecoded comments (FR-PL-9)", () => {
  test("are added, edited, resolved, reopened and deleted", async () => {
    const { id, preview } = await previewed();
    const late = await comment(preview, 21_000, "  Late  ");
    await comment(preview, 3_200, "Early");
    expect((await detail(id)).comments).toEqual([
      expect.objectContaining({ atMs: 3_200, text: "Early" }),
      {
        ...late,
        kind: "preview",
        version: 1,
        atMs: 21_000,
        text: "Late",
        context,
        resolved: false,
      },
    ]);

    const url = `/api/comments/${late.id}`;
    const change = async (payload: object) =>
      VideoDetail.parse((await send("PATCH", url, payload)).json()).comments[1];
    expect(await change({ text: "Too late" })).toMatchObject({
      text: "Too late",
      resolved: false,
    });
    expect(await change({ resolved: true })).toMatchObject({
      text: "Too late",
      resolved: true,
    });
    expect(await change({ resolved: false })).toMatchObject({
      resolved: false,
    });
    const left = VideoDetail.parse((await send("DELETE", url)).json());
    expect(left.comments.map((c) => c.text)).toEqual(["Early"]);

    // They go with their video.
    await db().delete(video).where(eq(video.id, id));
    expect(
      await db()
        .select()
        .from(videoComment)
        .where(eq(videoComment.videoId, id)),
    ).toEqual([]);
  });

  test("wrong ones are refused", async () => {
    const { id, preview } = await previewed();
    const good = { atMs: 0, text: "Hi", context };
    const add = async (stepId: string, payload: object) =>
      (await send("POST", `/api/steps/${stepId}/comments`, payload)).statusCode;
    expect(await add(preview, { ...good, text: " " })).toBe(422);
    expect(await add(randomUUID(), good)).toBe(404);
    // Nothing plays there.
    const storyboard = latest(await detail(id), "storyboard");
    expect(await add(storyboard.id, good)).toBe(422);

    const { id: commentId } = await comment(preview, 0, "Hi");
    const url = `/api/comments/${commentId}`;
    expect((await send("PATCH", url, {})).statusCode).toBe(422);
    const unknown = `/api/comments/${randomUUID()}`;
    expect((await send("PATCH", unknown, { resolved: true })).statusCode).toBe(
      404,
    );
    expect((await send("DELETE", unknown)).statusCode).toBe(404);

    // On a rejected video no revision can follow.
    await send("POST", `/api/steps/${preview}/gate`, {
      action: "reject",
      reason: null,
    });
    expect(await add(preview, good)).toBe(409);
  });

  test("a revision sends every open comment with its timecode to the agent, and its retry too", async () => {
    const { id, preview } = await previewed();
    await comment(preview, 21_000, "Show the terminal bigger");
    await comment(preview, 3_250, "This card lands late");
    const done = await comment(preview, 9_000, "Already fixed");
    await send("PATCH", `/api/comments/${done.id}`, { resolved: true });

    const storyboard = latest(await detail(id), "storyboard");
    const r = await send("POST", `/api/steps/${storyboard.id}/gate`, {
      action: "regenerate",
      comment: "",
    });
    expect(r.statusCode).toBe(200);
    const v2 = latest(VideoDetail.parse(r.json()), "storyboard");
    expect([v2.version, v2.status, v2.comment]).toEqual([2, "running", null]);

    const job = await claimFor(v2.id);
    const input = StoryboardInput.parse(job.input);
    const lines = input.comment!.split("\n").filter((l) => /^- At/.test(l));
    expect(lines).toEqual([
      '- At 0:03.2 (scene terminal@1; the voice says "three aliases cover"): This card lands late',
      '- At 0:21.0 (scene terminal@1; the voice says "three aliases cover"): Show the terminal bigger',
    ]);
    expect(input.comment).not.toContain("Already fixed");
    // The agent sees the plan it has to change.
    const sent = input.comment!;
    expect(JSON.parse(sent.slice(sent.indexOf("\n{") + 1))).toEqual(
      storyboard.output,
    );

    // The comments stay open: the owner checks the next version against them.
    expect((await detail(id)).comments.filter((c) => !c.resolved)).toHaveLength(
      2,
    );

    await send("POST", `/api/steps/${v2.id}/cancel`);
    const retried = await send("POST", `/api/steps/${v2.id}/retry`);
    const v3 = latest(VideoDetail.parse(retried.json()), "storyboard");
    expect(v3.version).toBe(3);
    // The memory was read when the job started (FR-SB-7); the rest is the same.
    expect({ ...StoryboardInput.parse(v3.input), recent: undefined }).toEqual({
      ...input,
      recent: undefined,
    });
  });

  test("the owner's own words come first, and the steps after a revised script get the open comments too", async () => {
    const { id, preview } = await previewed();
    await comment(preview, 5_000, "This claim is wrong");
    const script = latest(await detail(id), "script");
    const r = await send("POST", `/api/steps/${script.id}/gate`, {
      action: "regenerate",
      comment: "Shorter.",
    });
    const v2 = latest(VideoDetail.parse(r.json()), "script");
    expect(v2.comment).toBe("Shorter.");
    const job = await claimFor(v2.id);
    const { comment: sent } = job.input as { comment: string };
    expect(sent.startsWith("Shorter.\n\n")).toBe(true);
    expect(sent).toContain("- At 0:05.0");

    const done = await app.inject({
      method: "POST",
      url: `/api/worker/jobs/${job.id}/complete`,
      headers: auth,
      payload: { output: script.output, assetIds: [] },
    });
    expect(done.statusCode).toBe(200);
    await send("POST", `/api/steps/${v2.id}/gate`, { action: "approve" });
    const next = latest(await detail(id), "storyboard");
    const input = StoryboardInput.parse(next.input);
    expect(next.version).toBe(2);
    expect(input.comment).toContain("- At 0:05.0");
    // Its old plan was for the old script.
    expect(input.comment).not.toContain("previous version (JSON)");
  });

  test("a step with an agent and no open comment needs one; the voice has no agent to read any (FR-VO-11)", async () => {
    const { id, preview } = await previewed();
    const regenerate = async (kind: StepKind) =>
      send("POST", `/api/steps/${latest(await detail(id), kind).id}/gate`, {
        action: "regenerate",
        comment: "  ",
      });
    const none = await regenerate("storyboard");
    expect([none.statusCode, none.json().error]).toEqual([
      422,
      "a regeneration needs a comment",
    ]);
    await comment(preview, 5_000, "Too loud");
    expect((await regenerate("voice")).statusCode).toBe(200);
    const voice = latest(await detail(id), "voice");
    expect([voice.version, voice.comment]).toEqual([2, null]);
    expect(voice.input).toMatchObject({ comment: null });
  });
});
