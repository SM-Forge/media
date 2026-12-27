import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  ClaimedJob,
  type AgentId,
  type StepClaimedJob,
  StepDiff,
  VideoDetail,
  type GateAction,
  type StepKind,
} from "@media/schema";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { buildServer } from "../src/index.js";
import { runMigrations } from "../src/db/migrate.js";
import { channel, step, video } from "../src/db/schema.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { researchInput, type InputBuilder } from "../src/pipeline/inputs.js";
import { PipelineService } from "../src/pipeline/service.js";
import { freshDatabase } from "./helpers/db.js";
import { forgetJobs } from "./helpers/jobs.js";
import { channelInput } from "./helpers/fixtures.js";

// V1-18 Done when: every gate action tested (PRD FR-PL-3), plus the owner's
// retry of a failed step (TRD §6), the version diff (FR-PL-7) and moving a
// video on to its next step (FR-PL-1, FR-PL-6).
const TOKEN = "test-worker-token";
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
const script = {
  hooks: [
    { text: "Stop typing git status.", why: "habit" },
    { text: "Three aliases, one minute.", why: "promise" },
  ],
  chosenHook: 1,
  rationale: "the promise is concrete",
  sections: [{ kind: "hook", text: "Three aliases, one minute." }],
};

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let jobs: JobService;
let app: FastifyInstance;
let channelId: string;
const db = () => fresh.database.db;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url, {
    heartbeatSeconds: 10,
    monitorIntervalSeconds: 1,
    expireInSeconds: 60,
    retryDelaySeconds: 1,
  });
  jobs = new JobService(db(), queue);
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

beforeEach(() => forgetJobs(db()));

afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

/** Two steps of a video can be in the queue: the job of the other one is kept for its turn. */
const aside = new Map<string, StepClaimedJob>();
/** Claims until the job for `stepId` comes up; other jobs wait for their own turn. */
async function claimFor(stepId: string): Promise<StepClaimedJob> {
  const kept = aside.get(stepId);
  if (kept) return kept;
  for (let i = 0; i < 40; i += 1) {
    const r = await app.inject({
      method: "POST",
      url: "/api/worker/jobs/claim",
      headers: auth,
    });
    if (r.statusCode !== 200) continue;
    const job = ClaimedJob.parse(r.json().job);
    if (!("stepId" in job)) continue;
    if (job.stepId === stepId) return job;
    aside.set(job.stepId, job);
  }
  throw new Error(`no job for step ${stepId}`);
}

async function complete(job: ClaimedJob, output: unknown) {
  const r = await app.inject({
    method: "POST",
    url: `/api/worker/jobs/${job.id}/complete`,
    headers: auth,
    payload: { output, assetIds: [] },
  });
  expect(r.statusCode).toBe(200);
}

async function detail(id: string): Promise<VideoDetail> {
  const r = await app.inject({ method: "GET", url: `/api/videos/${id}` });
  return VideoDetail.parse(r.json());
}

/** The worker's script fixtures (apps/worker/test/fixtures/script). */
const workerFixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../worker/test/fixtures/script/${name}.json`,
        import.meta.url,
      ),
      "utf8",
    ),
  );

const latest = (v: VideoDetail, kind: StepKind) =>
  v.steps.filter((s) => s.kind === kind).at(-1)!;

const gate = (stepId: string, action: GateAction | object) =>
  app.inject({
    method: "POST",
    url: `/api/steps/${stepId}/gate`,
    payload: action,
  });

/** A video whose research brief waits for the owner. */
async function researched(title = "Git aliases") {
  const r = await app.inject({
    method: "POST",
    url: "/api/videos",
    payload: {
      channelId,
      title,
      topic: { type: "text", text: "git aliases that save typing" },
    },
  });
  const videoId = r.json().id as string;
  const research = latest(await detail(videoId), "research");
  await complete(await claimFor(research.id), brief);
  expect(latest(await detail(videoId), "research").status).toBe(
    "waiting_owner",
  );
  return { videoId, stepId: research.id };
}

describe("approve", () => {
  test("approving the brief starts the script with the brief and the channel's style (V1-15)", async () => {
    const { videoId, stepId } = await researched();
    const r = await gate(stepId, { action: "approve" });
    expect(r.statusCode).toBe(200);
    const v = VideoDetail.parse(r.json());
    expect(v.id).toBe(videoId);
    expect(v.status).toBe("in_progress");
    expect(v.steps.map((s) => [s.kind, s.version, s.status])).toEqual([
      ["topic", 1, "approved"],
      ["research", 1, "approved"],
      ["script", 1, "running"],
    ]);
    const s = latest(v, "script");
    expect(s.input).toEqual({
      title: "Git aliases",
      language: "en",
      brief,
      styleMd: "",
      ctaKeyword: "GIT",
      agentOrder: ["claude-cli", "codex-cli"],
      comment: null,
    });

    // The Studio holds results to the script rules too: a mixed-language script is refused.
    const job = await claimFor(s.id);
    const refused = await app.inject({
      method: "POST",
      url: `/api/worker/jobs/${job.id}/complete`,
      headers: auth,
      payload: { output: workerFixture("mixed-language"), assetIds: [] },
    });
    expect(refused.statusCode).toBe(422);
    expect(refused.json().issues[0].message).toBe(
      "this reads as French; the channel writes English",
    );
    await complete(job, workerFixture("en-script"));
    expect(latest(await detail(videoId), "script").status).toBe(
      "waiting_owner",
    );

    // Approving the script starts the storyboard (V1-16) and the voice, side by side (V12-54).
    const done = VideoDetail.parse(
      (
        await gate(latest(await detail(videoId), "script").id, {
          action: "approve",
        })
      ).json(),
    );
    expect(latest(done, "storyboard").status).toBe("running");
    expect(latest(done, "voice").status).toBe("running");
    await claimFor(latest(done, "storyboard").id);
  });

  test("only a step waiting for the owner can be approved", async () => {
    const { stepId } = await researched();
    await gate(stepId, { action: "approve" });
    const again = await gate(stepId, { action: "approve" });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe(
      'the research step is approved: "approve" does not apply',
    );
  });

  test("unknown steps, malformed ids and invalid actions are refused", async () => {
    expect((await gate(randomUUID(), { action: "approve" })).statusCode).toBe(
      404,
    );
    expect((await gate("nope", { action: "approve" })).statusCode).toBe(404);
    const { stepId } = await researched();
    expect((await gate(stepId, { action: "publish" })).statusCode).toBe(422);
  });
});

describe("edit", () => {
  test("saves the owner's edit as a new approved version, with a diff against the previous one", async () => {
    const { videoId, stepId } = await researched();
    const edited = { ...brief, avoid: ["Do not promise speed."] };
    const r = await gate(stepId, { action: "edit", output: edited });
    expect(r.statusCode).toBe(200);
    const research = VideoDetail.parse(r.json()).steps.filter(
      (s) => s.kind === "research",
    );
    expect(research.map((s) => [s.version, s.status])).toEqual([
      [1, "waiting_owner"],
      [2, "approved"],
    ]);
    expect(research[1]!.output).toEqual(edited);
    expect(research[1]!.input).toEqual(research[0]!.input);

    const diff = StepDiff.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/steps/${research[1]!.id}/diff`,
        })
      ).json(),
    );
    expect(diff.previousVersion).toBe(1);
    expect(diff.lines.filter((l) => l.op !== "same")).toEqual([
      { op: "remove", text: '  "avoid": [],' },
      { op: "add", text: '  "avoid": [' },
      { op: "add", text: '    "Do not promise speed."' },
      { op: "add", text: "  ]," },
    ]);
    const first = StepDiff.parse(
      (
        await app.inject({ method: "GET", url: `/api/steps/${stepId}/diff` })
      ).json(),
    );
    expect(first).toEqual({ previousVersion: null, lines: [] });
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/steps/${randomUUID()}/diff`,
        })
      ).statusCode,
    ).toBe(404);
    expect((await detail(videoId)).status).toBe("in_progress");
  });

  test("an edit must still match the step's schema: an unsourced number is refused", async () => {
    const { videoId, stepId } = await researched();
    const r = await gate(stepId, {
      action: "edit",
      output: { ...brief, angle: "Save 45 minutes" },
    });
    expect(r.statusCode).toBe(422);
    expect(r.json().issues[0].message).toBe(
      "the number 45 is not in any sourced fact",
    );
    expect(
      (await detail(videoId)).steps.filter((s) => s.kind === "research"),
    ).toHaveLength(1);
  });

  test("only the latest version can be acted on", async () => {
    const { stepId } = await researched();
    await gate(stepId, { action: "edit", output: brief });
    const r = await gate(stepId, { action: "approve" });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe(
      "version 1 of the research step is not the latest (2)",
    );
  });
});

describe("regenerate", () => {
  test("runs the step again as a new version, with the owner's comment for the agent", async () => {
    const { videoId, stepId } = await researched();
    const r = await gate(stepId, {
      action: "regenerate",
      comment: "Focus on beginners.",
    });
    expect(r.statusCode).toBe(200);
    const v2 = latest(VideoDetail.parse(r.json()), "research");
    expect([v2.version, v2.status, v2.comment]).toEqual([
      2,
      "running",
      "Focus on beginners.",
    ]);
    const job = await claimFor(v2.id);
    expect(job.stepVersion).toBe(2);
    // V12-24: with the version it is about, to change only that.
    const { comment } = job.input as { comment: string };
    expect(comment.startsWith("Focus on beginners.\n\nYour previous")).toBe(
      true,
    );
    expect(JSON.parse(comment.slice(comment.indexOf("\n{") + 1))).toEqual({
      ...brief,
      visualIdeas: [],
    });
    await complete(job, brief);
    expect(latest(await detail(videoId), "research").status).toBe(
      "waiting_owner",
    );
  });

  test("a regeneration needs a comment", async () => {
    const { stepId } = await researched();
    const r = await gate(stepId, { action: "regenerate", comment: "  " });
    expect(r.statusCode).toBe(422);
  });
});

describe("reject", () => {
  test("ends the video with its reason; nothing can change afterwards", async () => {
    const { videoId, stepId } = await researched();
    const r = await gate(stepId, { action: "reject", reason: "Off topic." });
    expect(r.statusCode).toBe(200);
    const v = VideoDetail.parse(r.json());
    expect(v.status).toBe("rejected");
    expect(latest(v, "research")).toMatchObject({
      status: "waiting_owner",
      comment: "Off topic.",
    });
    const after = await gate(stepId, { action: "approve" });
    expect(after.statusCode).toBe(409);
    expect(after.json().error).toBe("the video is rejected");
    expect((await detail(videoId)).status).toBe("rejected");
  });

  test("a video whose step failed is discarded the same way", async () => {
    const { videoId, stepId } = await researched();
    await db()
      .update(step)
      .set({ status: "failed", output: null })
      .where(eq(step.id, stepId));
    const r = await gate(stepId, { action: "reject", reason: null });
    expect(r.statusCode).toBe(200);
    const v = VideoDetail.parse(r.json());
    expect(v.status).toBe("rejected");
    expect(latest(v, "research").status).toBe("failed");
    const again = await app.inject({
      method: "POST",
      url: `/api/steps/${stepId}/retry`,
    });
    expect(again.statusCode).toBe(409);
    expect((await detail(videoId)).steps).toHaveLength(v.steps.length);
  });
});

describe("retry (TRD §6)", () => {
  test("a failed step runs again as a new version with the same input", async () => {
    const { videoId, stepId } = await researched();
    const regenerated = latest(
      VideoDetail.parse(
        (
          await gate(stepId, { action: "regenerate", comment: "Shorter." })
        ).json(),
      ),
      "research",
    );
    // The job is claimed, then the step fails for good.
    await claimFor(regenerated.id);
    await db()
      .update(step)
      .set({ status: "failed" })
      .where(eq(step.id, regenerated.id));

    const r = await app.inject({
      method: "POST",
      url: `/api/steps/${regenerated.id}/retry`,
    });
    expect(r.statusCode).toBe(200);
    const v3 = latest(VideoDetail.parse(r.json()), "research");
    expect([v3.version, v3.status, v3.comment]).toEqual([
      3,
      "running",
      "Shorter.",
    ]);
    expect(v3.input).toEqual(regenerated.input);
    await complete(await claimFor(v3.id), brief);
    expect(latest(await detail(videoId), "research").status).toBe(
      "waiting_owner",
    );
  });

  test("it follows the channel as it is now, and keeps what the owner asked for (V12-34)", async () => {
    const { stepId } = await researched();
    const again = await gate(stepId, {
      action: "regenerate",
      comment: "Shorter.",
    });
    const v2 = latest(VideoDetail.parse(again.json()), "research");
    await claimFor(v2.id);
    await db().update(step).set({ status: "failed" }).where(eq(step.id, v2.id));
    const order = (agentOrder: AgentId[]) =>
      db().update(channel).set({ agentOrder }).where(eq(channel.id, channelId));
    await order(["codex-cli"]);
    try {
      const r = await app.inject({
        method: "POST",
        url: `/api/steps/${v2.id}/retry`,
      });
      const v3 = latest(VideoDetail.parse(r.json()), "research");
      expect(v3.input).toEqual({
        ...(v2.input as object),
        agentOrder: ["codex-cli"],
      });
      expect((v3.input as { comment: string }).comment).toContain("Shorter.");
      await claimFor(v3.id);
    } finally {
      await order(["claude-cli", "codex-cli"]);
    }
  });

  test("only a failed step can be retried", async () => {
    const { stepId } = await researched();
    const r = await app.inject({
      method: "POST",
      url: `/api/steps/${stepId}/retry`,
    });
    expect(r.statusCode).toBe(409);
  });
});

describe("advancing the video (FR-PL-1, FR-PL-6)", () => {
  // A pipeline built here takes over the job service's approval listener;
  // give it back to one with the production builders after each test.
  afterEach(() => {
    new PipelineService(db(), jobs);
  });

  const scriptInput: InputBuilder = ({ approved }) => ({
    brief: approved.research?.output,
    briefVersion: approved.research?.version,
  });

  test("approving a step starts the next one with an input built from the approved outputs", async () => {
    const pipeline = new PipelineService(db(), jobs, {
      research: researchInput,
      script: scriptInput,
    });
    const { videoId, stepId } = await researched();
    await pipeline.gate(stepId, { action: "approve" });
    const s = latest(await detail(videoId), "script");
    expect([s.version, s.status]).toEqual([1, "running"]);
    expect(s.input).toEqual({ brief, briefVersion: 1 });

    await claimFor(s.id);
  });

  test("a stale step re-runs as a new version built from the newest approved outputs", async () => {
    const pipeline = new PipelineService(db(), jobs, {
      research: researchInput,
      script: scriptInput,
    });
    const { videoId, stepId } = await researched();
    await pipeline.gate(stepId, { action: "approve" });
    const s1 = latest(await detail(videoId), "script");
    await complete(await claimFor(s1.id), script);
    // A newer approved brief (V1-22 brings the owner's way back to an earlier step).
    await db()
      .insert(step)
      .values({
        videoId,
        kind: "research",
        version: 2,
        status: "approved",
        output: { ...brief, avoid: ["Hype."] },
      });
    await db()
      .update(step)
      .set({ status: "stale", stale: true })
      .where(eq(step.id, s1.id));
    await db().transaction((tx) => pipeline.advance(tx, videoId));
    const scripts = (await detail(videoId)).steps.filter(
      (x) => x.kind === "script",
    );
    expect(scripts.map((x) => [x.version, x.status, x.stale])).toEqual([
      [1, "stale", true],
      [2, "running", false],
    ]);
    expect(scripts[1]!.input).toEqual({
      brief: { ...brief, avoid: ["Hype."] },
      briefVersion: 2,
    });
    await claimFor(scripts[1]!.id);
  });

  test("in auto mode a completed step is approved with no gate and the next one starts", async () => {
    const [auto] = await db()
      .insert(channel)
      .values({
        ...channelInput("auto-research"),
        defaultModes: { research: "auto" },
      })
      .returning({ id: channel.id });
    const pipeline = new PipelineService(db(), jobs, {
      research: researchInput,
      script: scriptInput,
    });
    const r = await app.inject({
      method: "POST",
      url: "/api/videos",
      payload: {
        channelId: auto!.id,
        title: "Auto",
        topic: { type: "text", text: "auto mode research" },
      },
    });
    const videoId = r.json().id as string;
    await complete(
      await claimFor(latest(await detail(videoId), "research").id),
      brief,
    );
    const v = await detail(videoId);
    expect(latest(v, "research").status).toBe("approved");
    const s = latest(v, "script");
    expect(s.status).toBe("running");
    await claimFor(s.id);
    expect(pipeline).toBeDefined();
  });

  /** A video whose steps up to `last` are approved, inserted directly. */
  async function approvedUpTo(last: StepKind) {
    const [v] = await db()
      .insert(video)
      .values({
        channelId,
        title: `Up to ${last}`,
        topic: { type: "text", text: "pipeline order" },
      })
      .returning({ id: video.id });
    const kinds: StepKind[] = [
      "topic",
      "research",
      "script",
      "storyboard",
      "voice",
      "preview",
      "thumbnail",
      "final",
      "publish_pack",
    ];
    for (const kind of kinds.slice(0, kinds.indexOf(last) + 1))
      await db().insert(step).values({
        videoId: v!.id,
        kind,
        version: 1,
        status: "approved",
        output: {},
      });
    return v!.id;
  }

  test("a step whose earlier steps are in an older format cannot be made again, and says why", async () => {
    const pipeline = new PipelineService(db(), jobs);
    const videoId = await approvedUpTo("voice");
    const [preview] = await db()
      .insert(step)
      .values({
        videoId,
        kind: "preview",
        version: 1,
        status: "waiting_owner",
        input: { storyboardStepVersion: 1, voiceStepVersion: 1 },
        output: { storyboardStepVersion: 1, voiceStepVersion: 1 },
      })
      .returning();
    await expect(
      pipeline.gate(preview!.id, { action: "regenerate", comment: "again" }),
    ).rejects.toThrow(/Make the \w+ again first$/);
  });

  test("once the publish pack is approved the video is done; a finished video does not move", async () => {
    const pipeline = new PipelineService(db(), jobs);
    const videoId = await approvedUpTo("publish_pack");
    await db().transaction((tx) => pipeline.advance(tx, videoId));
    expect((await detail(videoId)).status).toBe("done");
    await db().transaction((tx) => pipeline.advance(tx, videoId));
    await db().transaction((tx) => pipeline.advance(tx, randomUUID()));
    expect(
      await db()
        .select()
        .from(step)
        .where(and(eq(step.videoId, videoId), eq(step.version, 2))),
    ).toEqual([]);
  });
});

test("without a database and a queue the step routes answer 503", async () => {
  const bare = buildServer();
  try {
    for (const [method, url] of [
      ["POST", `/api/steps/${randomUUID()}/gate`],
      ["POST", `/api/steps/${randomUUID()}/retry`],
      ["GET", `/api/steps/${randomUUID()}/diff`],
    ] as const) {
      const r = await bare.inject({
        method,
        url,
        ...(method === "POST" ? { payload: { action: "approve" } } : {}),
      });
      expect(r.statusCode, url).toBe(503);
    }
  } finally {
    await bare.close();
  }
});
