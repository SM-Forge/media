import { readFileSync } from "node:fs";
import {
  ClaimedJob,
  type StepClaimedJob,
  VideoDetail,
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
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

// V1-16 Done when: invalid output retried twice, then shown at the gate.
// Also: the storyboard step's input, and the plan rules the Studio enforces.
const TOKEN = "storyboard-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const worker = (path: string): unknown =>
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

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url, {
    heartbeatSeconds: 10,
    monitorIntervalSeconds: 1,
    expireInSeconds: 60,
    retryDelaySeconds: 1,
  });
  const jobs = new JobService(fresh.database.db, queue);
  await jobs.start();
  app = buildServer({
    db: fresh.database.db,
    jobs,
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
const complete = (job: ClaimedJob, output: unknown) =>
  post(`/api/worker/jobs/${job.id}/complete`, { output, assetIds: [] });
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

/** A video whose script is approved: its storyboard step is running. */
async function scripted(): Promise<string> {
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
  const research = latest(await detail(id), "research");
  expect(
    (await complete(await claimFor(research.id), worker("research/text-brief")))
      .statusCode,
  ).toBe(200);
  await approve(research.id);
  const script = latest(await detail(id), "script");
  expect(
    (await complete(await claimFor(script.id), worker("script/en-script")))
      .statusCode,
  ).toBe(200);
  await approve(script.id);
  return id;
}

/** The plan fixture, on this test's channel. */
function plan(name = "plan"): StoryboardOutput {
  const p = structuredClone(worker(`storyboard/${name}`)) as StoryboardOutput;
  p.plan.channelId = channelId;
  return p;
}

describe("storyboard step (FR-SB-1, FR-SB-2)", () => {
  test("starts when the script is approved, with the script and the channel's style", async () => {
    const id = await scripted();
    const sb = latest(await detail(id), "storyboard");
    expect(sb.status).toBe("running");
    expect(sb.input).toEqual({
      channelId,
      language: "en",
      script: worker("script/en-script"),
      styleMd: "",
      captionStyle: "pop",
      agentOrder: ["claude-cli", "codex-cli"],
      comment: null,
      avatar: false,
      presenter: false,
      visuals: [],
      facts: expect.arrayContaining([expect.any(String)]),
      // Each site once, for what a scene may name as its source (V12-44).
      sources: expect.arrayContaining([expect.stringMatching(/^https?:/)]),
      brandKit: expect.objectContaining({ palette: expect.any(Object) }),
      mostDrawings: 2,
    });

    // The Studio holds the plan to the script: a section with no scene is refused.
    const job = await claimFor(sb.id);
    const refused = await complete(job, plan("missing-section"));
    expect(refused.statusCode).toBe(422);
    expect(refused.json().issues[0].message).toBe(
      "no scene covers section 5 (outcome)",
    );
    const other = plan();
    other.plan.language = "fr";
    expect((await complete(job, other)).statusCode).toBe(422);

    expect((await complete(job, plan())).statusCode).toBe(200);
    const done = latest(await detail(id), "storyboard");
    expect(done.status).toBe("waiting_owner");
    expect(done.failure).toBeNull();
  });

  test("invalid output is retried twice, telling the agent why, then the failure shows at the gate", async () => {
    const id = await scripted();
    const sb = latest(await detail(id), "storyboard");
    const reasons = [
      "scene s10 (bullet-list@1) lasts 1000 ms, allowed 3000–6000 ms",
      "scene s9 uses terminal-graph@1, which is not in the library",
      "no scene covers section 5 (outcome)",
    ];
    const seen: (string | undefined)[] = [];
    for (const [attempt, detail] of reasons.entries()) {
      const job = await claimFor(sb.id);
      expect(job.attempt).toBe(attempt + 1);
      seen.push(job.lastFailure);
      const r = await post(`/api/worker/jobs/${job.id}/fail`, {
        reason: "invalid_output",
        detail,
      });
      expect(r.statusCode).toBe(200);
    }
    expect(seen).toEqual([undefined, reasons[0], reasons[1]]);

    const failed = latest(await detail(id), "storyboard");
    expect(failed.status).toBe("failed");
    expect(failed.failure).toEqual({
      reason: "invalid_output",
      detail: reasons[2],
    });

    // The owner retries: a new version, with a clean slate.
    const r = await app.inject({
      method: "POST",
      url: `/api/steps/${failed.id}/retry`,
    });
    const v2 = latest(VideoDetail.parse(r.json()), "storyboard");
    expect([v2.version, v2.status, v2.failure]).toEqual([2, "running", null]);
    const job = await claimFor(v2.id);
    expect(job.lastFailure).toBeUndefined();
    expect((await complete(job, plan())).statusCode).toBe(200);
  });
});
