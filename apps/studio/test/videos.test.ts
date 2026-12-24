import { randomUUID } from "node:crypto";
import { ClaimedJob, Video, VideoDetail } from "@media/schema";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { buildServer } from "../src/index.js";
import { runMigrations } from "../src/db/migrate.js";
import { channel } from "../src/db/schema.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

// V1-14: a manual topic starts a video; its research job carries what the
// worker needs, and the Studio accepts only briefs whose numbers are sourced.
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

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let app: FastifyInstance;
const ids = { en: "", fr: "", archived: "" };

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
  const rows = await fresh.database.db
    .insert(channel)
    .values([
      channelInput(),
      {
        ...channelInput("chaine-fr"),
        language: "fr",
        agentOrder: ["codex-cli", "claude-cli"],
      },
      { ...channelInput("old"), archivedAt: new Date() },
    ])
    .returning({ id: channel.id, slug: channel.slug });
  const by = new Map(rows.map((r) => [r.slug, r.id]));
  ids.en = by.get("dev-shorts")!;
  ids.fr = by.get("chaine-fr")!;
  ids.archived = by.get("old")!;
}, 60_000);

afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

const create = (body: unknown) =>
  app.inject({ method: "POST", url: "/api/videos", payload: body as object });

async function claim(): Promise<ClaimedJob> {
  const res = await app.inject({
    method: "POST",
    url: "/api/worker/jobs/claim",
    headers: auth,
  });
  expect(res.statusCode).toBe(200);
  return ClaimedJob.parse(res.json().job);
}

async function detail(id: string): Promise<VideoDetail> {
  const res = await app.inject({ method: "GET", url: `/api/videos/${id}` });
  expect(res.statusCode).toBe(200);
  return VideoDetail.parse(res.json());
}

describe("POST /api/videos (FR-TP-1)", () => {
  test("a text topic starts the video: topic approved, research queued with the channel's language and agents", async () => {
    const topic = { type: "text", text: "git aliases that save typing" };
    const res = await create({
      channelId: ids.en,
      title: "Git aliases",
      topic,
    });
    expect(res.statusCode).toBe(201);
    const video = Video.parse(res.json());
    expect(video).toMatchObject({
      channelId: ids.en,
      title: "Git aliases",
      topic,
      status: "in_progress",
    });

    const job = await claim();
    expect(job.kind).toBe("research");
    expect(job.input).toEqual({
      title: "Git aliases",
      topic,
      language: "en",
      agentOrder: ["claude-cli", "codex-cli"],
      comment: null,
    });

    const steps = (await detail(video.id)).steps;
    expect(steps.map((s) => [s.kind, s.version, s.status])).toEqual([
      ["topic", 1, "approved"],
      ["research", 1, "running"],
    ]);
    expect(steps[0]!.output).toEqual({ title: "Git aliases", topic });

    // A brief whose numbers are all sourced completes; the owner reviews it next (manual mode).
    const done = await app.inject({
      method: "POST",
      url: `/api/worker/jobs/${job.id}/complete`,
      headers: auth,
      payload: { output: brief, assetIds: [] },
    });
    expect(done.statusCode).toBe(200);
    const after = (await detail(video.id)).steps[1]!;
    expect(after.status).toBe("waiting_owner");
    expect(after.output).toEqual(brief);
  });

  test("the Studio refuses a brief with a number no fact backs, and the step keeps running", async () => {
    const res = await create({
      channelId: ids.fr,
      title: "Les alias git",
      topic: { type: "url", url: "https://example.org/alias-git" },
    });
    const video = Video.parse(res.json());
    const job = await claim();
    expect(job.input).toMatchObject({
      language: "fr",
      agentOrder: ["codex-cli", "claude-cli"],
    });

    const rejected = await app.inject({
      method: "POST",
      url: `/api/worker/jobs/${job.id}/complete`,
      headers: auth,
      payload: {
        output: { ...brief, angle: "Gagnez 45 minutes par semaine" },
        assetIds: [],
      },
    });
    expect(rejected.statusCode).toBe(422);
    expect(rejected.json().issues).toEqual([
      expect.objectContaining({
        path: ["angle"],
        message: "the number 45 is not in any sourced fact",
      }),
    ]);
    expect((await detail(video.id)).steps[1]!.status).toBe("running");
  });

  test("an app promo from a folder in a home is refused, with the reason", async () => {
    const res = await create({
      channelId: ids.en,
      title: "My app",
      topic: { type: "app", repo: "/Users/someone/code/app" },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().issues).toEqual([
      expect.objectContaining({
        path: ["topic", "repo"],
        message: expect.stringContaining("cannot read your home folder"),
      }),
    ]);
  });

  test("an app promo keeps its repo reference for the worker", async () => {
    const topic = { type: "app", repo: "/srv/repos/tasklet" };
    const res = await create({ channelId: ids.en, title: "Tasklet", topic });
    expect(res.statusCode).toBe(201);
    expect((await claim()).input).toMatchObject({ topic });
  });

  test("refuses an invalid body, an unknown channel and an archived one", async () => {
    const topic = { type: "text", text: "git aliases" };
    const relative = await create({
      channelId: ids.en,
      title: "x",
      topic: { type: "app", repo: "../tasklet" },
    });
    expect(relative.statusCode).toBe(422);
    expect((await create({ channelId: ids.en, topic })).statusCode).toBe(422);

    const unknown = await create({
      channelId: randomUUID(),
      title: "x",
      topic,
    });
    expect(unknown.statusCode).toBe(422);
    expect(unknown.json().error).toMatch(/^unknown channel/);

    const archived = await create({
      channelId: ids.archived,
      title: "x",
      topic,
    });
    expect(archived.statusCode).toBe(409);
    expect(archived.json().error).toBe(
      "the channel is archived: restore it first",
    );
  });
});

describe("GET /api/videos/:id", () => {
  test("404 for an unknown or malformed id", async () => {
    for (const id of [randomUUID(), "nope"]) {
      const res = await app.inject({ method: "GET", url: `/api/videos/${id}` });
      expect(res.statusCode).toBe(404);
    }
  });
});

test("without a database and a queue the video routes answer 503", async () => {
  const bare = buildServer();
  try {
    const res = await bare.inject({
      method: "POST",
      url: "/api/videos",
      payload: {
        channelId: ids.en,
        title: "x",
        topic: { type: "text", text: "abc" },
      },
    });
    expect(res.statusCode).toBe(503);
    expect(
      (await bare.inject({ method: "GET", url: `/api/videos/${ids.en}` }))
        .statusCode,
    ).toBe(503);
  } finally {
    await bare.close();
  }
});
