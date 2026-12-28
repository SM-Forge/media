import { randomUUID } from "node:crypto";
import {
  ChannelTopics,
  topicKeys,
  type TopicSource,
  type TrendScanInput,
  type TrendScanOutput,
  type TrendTopic,
} from "@media/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { buildServer } from "../src/index.js";
import { runMigrations } from "../src/db/migrate.js";
import { channel, trendScan, trendTopic, video } from "../src/db/schema.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { PipelineService } from "../src/pipeline/service.js";
import { VideoService } from "../src/videos/service.js";
import { TrendService } from "../src/trends/service.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

// V11-01b Done when (PRD FR-TP-2): a daily scored topic list per channel,
// deduplicated against the channel's past videos and earlier suggestions;
// scans run daily and on demand, with retries and usage-limit pauses as for
// steps; the API lists, dismisses and makes a video from a topic.

const TOKEN = "test-worker-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const SOURCES: TopicSource[] = [{ type: "hacker_news" }];
let clock = new Date("2026-12-23T05:30:00Z");

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let trends: TrendService;
let jobs: JobService;
let app: FastifyInstance;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url, {
    heartbeatSeconds: 10,
    monitorIntervalSeconds: 1,
    expireInSeconds: 60,
    retryDelaySeconds: 1,
  });
  trends = new TrendService(fresh.database.db, queue, () => clock);
  jobs = new JobService(fresh.database.db, queue, undefined, trends);
  await jobs.start();
  app = buildServer({
    jobs,
    trends,
    db: fresh.database.db,
    workerToken: TOKEN,
    claimWaitMs: 1_500,
    claimPollMs: 100,
  });
}, 60_000);

afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

const db = () => fresh.database.db;
const inject = (method: "GET" | "POST", url: string, payload?: object) =>
  app.inject({ method, url, headers: auth, payload: payload ?? {} });

async function newChannel(
  slug: string,
  over: Partial<typeof channel.$inferInsert> = {},
) {
  const [c] = await db()
    .insert(channel)
    .values({
      ...channelInput(slug),
      topicSources: SOURCES,
      topicBrief: "Terminal tips.",
      ...over,
    })
    .returning();
  return c!.id;
}

/** Claims until the job of `scanId` comes up; other jobs are completed out of the way. */
async function claimScan(scanId: string, tries = 40) {
  for (let i = 0; i < tries; i++) {
    const r = await inject("POST", "/api/worker/jobs/claim");
    if (r.statusCode !== 200) continue;
    const job = r.json().job;
    if (job.scanId === scanId) return job;
    await inject("POST", `/api/worker/jobs/${job.id}/fail`, {
      reason: "error",
      detail: "not this test's job",
    });
  }
  throw new Error(`no job for scan ${scanId}`);
}

const scanRow = async (id: string) =>
  (await db().select().from(trendScan).where(eq(trendScan.id, id)))[0]!;

const item = (
  title: string,
  url: string,
  score: number,
): Omit<TrendTopic, "mark"> => ({
  source: SOURCES[0]!,
  title,
  url,
  signal: "100 points, 20 comments on Hacker News",
  publishedAt: "2026-12-22T20:00:00.000Z",
  score,
  why: `why ${title}`,
  angle: `angle ${title}`,
  keys: topicKeys({ title, url }),
});

const output = (topics: TrendTopic[]): TrendScanOutput => ({
  topics,
  candidates: 40,
  sources: [
    { source: SOURCES[0]!, status: "ok", items: 40, detail: "0 already seen" },
  ],
});

async function startScan(channelId: string) {
  const r = await inject("POST", `/api/channels/${channelId}/topics/scan`);
  expect(r.statusCode).toBe(202);
  return r.json().id as string;
}

describe("starting a scan", () => {
  test("refused for an unknown or archived channel, or one with no sources", async () => {
    expect(
      (await inject("POST", `/api/channels/${randomUUID()}/topics/scan`))
        .statusCode,
    ).toBe(404);
    const archived = await newChannel("archived-one", {
      archivedAt: new Date(),
    });
    const noSources = await newChannel("no-sources", { topicSources: [] });
    for (const id of [archived, noSources]) {
      const r = await inject("POST", `/api/channels/${id}/topics/scan`);
      expect(r.statusCode).toBe(409);
    }
    expect(
      (await inject("POST", `/api/channels/${noSources}/topics/scan`)).json()
        .error,
    ).toMatch(/no topic sources/);
  });

  test("the input excludes past videos and the last 30 days of suggestions; one scan at a time", async () => {
    const channelId = await newChannel("input-check");
    await db()
      .insert(video)
      .values([
        {
          channelId,
          title: "Git worktree explained",
          topic: { type: "url", url: "https://example.org/worktree" },
        },
        {
          channelId,
          title: "Docker compose profiles",
          topic: { type: "text", text: "compose profiles in practice" },
        },
      ]);
    // An earlier scan's topics: one recent, one older than 30 days.
    const [old] = await db()
      .insert(trendScan)
      .values({
        channelId,
        date: "2026-11-01",
        status: "done",
        input: {} as TrendScanInput,
      })
      .returning();
    const recent = item(
      "A recent suggestion about shells",
      "https://example.org/recent",
      70,
    );
    const stale = item(
      "An old suggestion about editors",
      "https://example.org/stale",
      60,
    );
    await db()
      .insert(trendTopic)
      .values([
        { ...recent, scanId: old!.id, channelId, rank: 1, publishedAt: null },
        {
          ...stale,
          scanId: old!.id,
          channelId,
          rank: 2,
          publishedAt: null,
          createdAt: new Date("2026-11-01T05:30:00Z"),
        },
      ]);

    const scanId = await startScan(channelId);
    const { input, status, date } = await scanRow(scanId);
    expect([status, date]).toEqual(["queued", "2026-12-23"]);
    expect(input.channel).toEqual({
      name: "Dev Shorts",
      language: "en",
      brief: "Terminal tips.",
    });
    expect(input.sources).toEqual(SOURCES);
    expect(input.agentOrder).toEqual(["claude-cli", "codex-cli"]);
    expect(input.pastTitles).toEqual(
      expect.arrayContaining([
        "Git worktree explained",
        "Docker compose profiles",
      ]),
    );
    expect(input.exclude).toEqual(
      expect.arrayContaining([
        "url:example.org/worktree",
        "title:git worktree explained",
        "title:compose profiles in practice",
        ...recent.keys,
      ]),
    );
    expect(input.exclude).not.toContain(stale.keys[0]);

    const again = await inject(
      "POST",
      `/api/channels/${channelId}/topics/scan`,
    );
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toMatch(/already running/);
    const job = await claimScan(scanId);
    await inject("POST", `/api/worker/jobs/${job.id}/complete`, {
      output: output([]),
      assetIds: [],
    });
  });

  test("a queue that refuses the job leaves the scan failed, not stuck", async () => {
    const channelId = await newChannel("queue-down");
    const broken = new TrendService(db(), {
      send: async () => {
        throw new Error("queue down");
      },
      cancel: async () => {},
    });
    await expect(broken.scan(channelId)).rejects.toThrow("queue down");
    const [row] = await db()
      .select()
      .from(trendScan)
      .where(eq(trendScan.channelId, channelId));
    expect([row!.status, row!.failure?.detail]).toEqual([
      "failed",
      "the job queue refused the scan",
    ]);
  });
});

describe("the worker side of a scan", () => {
  test("claim → complete: topics stored best first, minus what was seen since the scan started", async () => {
    const channelId = await newChannel("full-run");
    const scanId = await startScan(channelId);
    const job = await claimScan(scanId);
    expect(job.kind).toBe("trend_scan");
    expect(job.stepId).toBeUndefined();
    expect(job.input.channel.name).toBe("Dev Shorts");
    expect((await scanRow(scanId)).status).toBe("running");

    // The owner starts a video on one of the pages while the scan runs.
    await db()
      .insert(video)
      .values({
        channelId,
        title: "Bash six is out",
        topic: { type: "url", url: "https://example.org/bash-6" },
      });
    const done = await inject("POST", `/api/worker/jobs/${job.id}/complete`, {
      output: output([
        item(
          "A terminal multiplexer in 400 lines",
          "https://example.org/mux",
          90,
        ),
        item("Bash 6 and its new completion", "https://example.org/bash-6", 80),
        item("Fish 4.2 release notes", "https://example.org/fish", 60),
      ]),
      assetIds: [],
    });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toEqual({ status: "completed", scanStatus: "done" });

    const list = ChannelTopics.parse(
      (await inject("GET", `/api/channels/${channelId}/topics`)).json(),
    );
    expect(list.latest).toMatchObject({
      id: scanId,
      status: "done",
      candidates: 40,
      date: "2026-12-23",
      failure: null,
    });
    expect(list.latest!.sources).toHaveLength(1);
    expect(
      list.topics.map((t) => [t.rank, t.title, t.score, t.status]),
    ).toEqual([
      [1, "A terminal multiplexer in 400 lines", 90, "new"],
      [2, "Fish 4.2 release notes", 60, "new"],
    ]);
    expect(list.topics[0]).toMatchObject({
      why: "why A terminal multiplexer in 400 lines",
      angle: "angle A terminal multiplexer in 400 lines",
      publishedAt: "2026-12-22T20:00:00.000Z",
      videoId: null,
    });

    // A second report of the same job changes nothing.
    const twice = await inject("POST", `/api/worker/jobs/${job.id}/complete`, {
      output: output([]),
      assetIds: [],
    });
    expect(twice.json()).toEqual({ status: "ignored" });

    // The next scan never offers these topics again.
    const next = await startScan(channelId);
    expect((await scanRow(next)).input.exclude).toEqual(
      expect.arrayContaining(list.topics.flatMap((t) => topicKeys(t))),
    );
    const nextJob = await claimScan(next);
    await inject("POST", `/api/worker/jobs/${nextJob.id}/complete`, {
      output: output([]),
      assetIds: [],
    });
    // The newest finished scan had no topics: the list is empty, not the old one.
    const after = (
      await inject("GET", `/api/channels/${channelId}/topics`)
    ).json();
    expect([after.latest.id, after.topics]).toEqual([next, []]);
  });

  test("a result with uploads, or not matching the schema, is refused", async () => {
    const channelId = await newChannel("bad-results");
    const scanId = await startScan(channelId);
    const job = await claimScan(scanId);
    const withAsset = await inject(
      "POST",
      `/api/worker/jobs/${job.id}/complete`,
      {
        output: output([]),
        assetIds: [randomUUID()],
      },
    );
    expect(withAsset.statusCode).toBe(422);
    const invalid = await inject(
      "POST",
      `/api/worker/jobs/${job.id}/complete`,
      {
        output: { topics: "no" },
        assetIds: [],
      },
    );
    expect(invalid.statusCode).toBe(422);
    expect(invalid.json().error).toMatch(/trend_scan schema/);
    const upload = await inject("POST", "/api/worker/assets", {
      kind: "final",
      bytes: 10,
      sha256: "a".repeat(64),
      mime: "video/mp4",
      jobId: job.id,
    });
    expect(upload.statusCode).toBe(422);
    expect(upload.json().error).toMatch(/uploads no assets/);
    expect((await scanRow(scanId)).status).toBe("running");
    await inject("POST", `/api/worker/jobs/${job.id}/complete`, {
      output: output([]),
      assetIds: [],
    });
  });

  test("failures: retried with the reason, then failed for good", async () => {
    const channelId = await newChannel("failing");
    const scanId = await startScan(channelId);
    let job = await claimScan(scanId);
    for (let attempt = 1; attempt <= 3; attempt++) {
      expect(job.attempt).toBe(attempt);
      if (attempt > 1)
        expect(job.lastFailure).toBe(`attempt ${attempt - 1} failed`);
      const r = await inject("POST", `/api/worker/jobs/${job.id}/fail`, {
        reason: "error",
        detail: `attempt ${attempt} failed`,
      });
      expect(r.json()).toEqual({
        status: "recorded",
        scanStatus: attempt < 3 ? "queued" : "failed",
      });
      if (attempt < 3) job = await claimScan(scanId);
    }
    const row = await scanRow(scanId);
    expect([row.status, row.failure]).toEqual([
      "failed",
      { reason: "error", detail: "attempt 3 failed" },
    ]);
    const list = (
      await inject("GET", `/api/channels/${channelId}/topics`)
    ).json();
    expect([list.latest.status, list.topics]).toEqual(["failed", []]);
  }, 30_000);

  test("a usage limit pauses the scan and brings it back at the reset, with no retry used", async () => {
    const channelId = await newChannel("limited");
    const scanId = await startScan(channelId);
    const job = await claimScan(scanId);
    const r = await inject("POST", `/api/worker/jobs/${job.id}/fail`, {
      reason: "usage_limit",
      detail: "every agent reached its usage limit",
      retryAt: new Date(Date.now() + 1_000).toISOString(),
    });
    expect(r.json()).toEqual({
      status: "recorded",
      scanStatus: "paused_usage_limit",
    });
    expect((await scanRow(scanId)).status).toBe("paused_usage_limit");
    const back = await claimScan(scanId);
    expect(back.attempt).toBe(1);
    expect((await scanRow(scanId)).status).toBe("running");
    await inject("POST", `/api/worker/jobs/${back.id}/complete`, {
      output: output([]),
      assetIds: [],
    });
  });

  test("an expired scan job fails the scan; a job for a finished scan is dropped", async () => {
    const channelId = await newChannel("expired");
    const scanId = await startScan(channelId);
    await claimScan(scanId);
    await jobs.retriesExhausted({ scanId });
    const row = await scanRow(scanId);
    expect([row.status, row.failure?.reason]).toEqual(["failed", "timeout"]);
    // Nothing for a finished scan: the stale job is dropped at claim time.
    await queue.send({ scanId }, "trend_scan");
    const r = await inject("POST", "/api/worker/jobs/claim");
    expect(r.statusCode).toBe(204);
    // Reports for a scan that is no longer running are ignored.
    expect(
      await trends.failed(scanId, { reason: "error", detail: "x" }, true),
    ).toEqual({
      status: "ignored",
    });
    expect(await trends.complete(scanId, output([]))).toEqual({
      status: "ignored",
    });
  });
});

describe("using the list", () => {
  async function listWithTopics(slug: string) {
    const channelId = await newChannel(slug);
    const scanId = await startScan(channelId);
    const job = await claimScan(scanId);
    await inject("POST", `/api/worker/jobs/${job.id}/complete`, {
      output: output([
        item("Zellij layouts in one minute", "https://example.org/zellij", 85),
        item("The new git switch flags", "https://example.org/git-switch", 75),
      ]),
      assetIds: [],
    });
    const list = ChannelTopics.parse(
      (await inject("GET", `/api/channels/${channelId}/topics`)).json(),
    );
    return { channelId, topics: list.topics };
  }

  test("make a video: a URL topic on the page, the topic marked used", async () => {
    const { channelId, topics } = await listWithTopics("make-video");
    const r = await inject("POST", `/api/topics/${topics[0]!.id}/video`);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({
      channelId,
      title: "Zellij layouts in one minute",
      topic: { type: "url", url: "https://example.org/zellij" },
      status: "in_progress",
    });
    const after = (
      await inject("GET", `/api/channels/${channelId}/topics`)
    ).json();
    expect(after.topics[0]).toMatchObject({
      status: "used",
      videoId: r.json().id,
    });
    expect(
      (await inject("POST", `/api/topics/${topics[0]!.id}/video`)).statusCode,
    ).toBe(409);
    expect(
      (await inject("POST", `/api/topics/${topics[0]!.id}/dismiss`)).statusCode,
    ).toBe(409);
  });

  test("FR-TP-2: a deleted video's topic stays used beyond suggestion expiry", async () => {
    const { channelId, topics } = await listWithTopics("used-after-delete");
    const id = topics[0]!.id;
    const made = await inject("POST", `/api/topics/${id}/video`);
    await db()
      .update(trendTopic)
      .set({ createdAt: new Date("2025-01-01") })
      .where(eq(trendTopic.id, id));
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/videos/${made.json().id}`,
        })
      ).statusCode,
    ).toBe(204);
    const [kept] = await db()
      .select()
      .from(trendTopic)
      .where(eq(trendTopic.id, id));
    expect(kept).toMatchObject({ status: "used", videoId: null });
    const scan = await scanRow(await startScan(channelId));
    expect(scan.input.exclude).toEqual(expect.arrayContaining(kept!.keys));
    expect(scan.input.pastTitles).not.toContain(made.json().title);
    const job = await claimScan(scan.id);
    await inject("POST", `/api/worker/jobs/${job.id}/complete`, {
      output: output([item(kept!.title, kept!.url, 85)]),
      assetIds: [],
    });
    expect(
      await db()
        .select()
        .from(trendTopic)
        .where(eq(trendTopic.scanId, scan.id)),
    ).toHaveLength(0);
  });

  test("FR-TP-2: delete immediately after creation commits, before makeVideo returns", async () => {
    const { topics } = await listWithTopics("delete-on-commit");
    const id = topics[0]!.id;
    const videos = new VideoService(db(), new PipelineService(db(), jobs));
    const create = videos.create.bind(videos);
    vi.spyOn(videos, "create").mockImplementationOnce(async (...args) => {
      const made = await create(...args);
      const [linked] = await db()
        .select()
        .from(trendTopic)
        .where(eq(trendTopic.id, id));
      expect(linked?.videoId).toBe(made.id);
      await videos.remove(made.id);
      return made;
    });
    await trends.makeVideo(id, videos);
    const [kept] = await db()
      .select()
      .from(trendTopic)
      .where(eq(trendTopic.id, id));
    expect(kept).toMatchObject({ status: "used", videoId: null });
    expect((await inject("POST", `/api/topics/${id}/video`)).statusCode).toBe(
      409,
    );
  });

  test("make a video with an edited title; two requests make one video", async () => {
    const { channelId, topics } = await listWithTopics("make-titled");
    const make = (i: number, body: object) =>
      inject("POST", `/api/topics/${topics[i]!.id}/video`, body);
    expect((await make(0, { title: "" })).statusCode).toBe(422);
    expect((await make(0, { title: "x".repeat(121) })).statusCode).toBe(422);
    const both = await Promise.all([
      make(0, { title: "Layouts, my way" }),
      make(0, { title: "Layouts, my way" }),
    ]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(both.find((r) => r.statusCode === 409)!.body).toContain(
      "a video was already made from this topic",
    );
    const videos = (
      await inject("GET", `/api/videos?channelId=${channelId}`)
    ).json() as { title: string }[];
    expect(videos.map((v) => v.title)).toEqual(["Layouts, my way"]);
  });

  test("make a video at a set hour (FR-PL-12); a refused hour leaves the topic", async () => {
    const { topics } = await listWithTopics("make-tonight");
    const make = (startAt: string) =>
      inject("POST", `/api/topics/${topics[0]!.id}/video`, { startAt });
    expect((await make("tonight")).statusCode).toBe(422);
    expect((await make("2020-01-01T23:00:00Z")).statusCode).toBe(422);
    const startAt = new Date(Date.now() + 3_600_000).toISOString();
    const r = await make(startAt);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ startAt, startedAt: null });
  });

  test("dismiss: the topic stays in the list as dismissed, and can still become a video", async () => {
    const { topics } = await listWithTopics("dismiss");
    const r = await inject("POST", `/api/topics/${topics[1]!.id}/dismiss`);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ id: topics[1]!.id, status: "dismissed" });
    expect(
      (await inject("POST", `/api/topics/${topics[1]!.id}/video`)).statusCode,
    ).toBe(201);
  });

  test("restore takes a dismissal back, once; a used topic stays used", async () => {
    const { channelId, topics } = await listWithTopics("restore");
    const post = (what: string) =>
      inject("POST", `/api/topics/${topics[1]!.id}/${what}`);
    await post("dismiss");
    for (let i = 0; i < 2; i++) {
      const r = await post("restore");
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ id: topics[1]!.id, status: "new" });
    }
    const { events } = (
      await inject("GET", `/api/events?channelId=${channelId}`)
    ).json() as { events: { type: string }[] };
    expect(events.filter((e) => e.type === "topic_restored")).toHaveLength(1);
    expect((await post("video")).statusCode).toBe(201);
    expect((await post("restore")).statusCode).toBe(409);
  });

  test("unknown ids: 404", async () => {
    for (const url of [
      `/api/topics/${randomUUID()}/restore`,
      `/api/topics/${randomUUID()}/dismiss`,
      `/api/topics/${randomUUID()}/video`,
      "/api/topics/not-a-uuid/video",
    ])
      expect((await inject("POST", url)).statusCode).toBe(404);
    expect(
      (await inject("GET", `/api/channels/${randomUUID()}/topics`)).statusCode,
    ).toBe(404);
  });

  test("a channel never scanned has no list", async () => {
    const channelId = await newChannel("never-scanned");
    expect(
      (await inject("GET", `/api/channels/${channelId}/topics`)).json(),
    ).toEqual({
      latest: null,
      topics: [],
      topicsDate: null,
    });
  });
});

describe("the daily run", () => {
  test("one scan per live channel with sources and none today; the rest is skipped", async () => {
    // A day no real clock is on: other test files scan on today's date.
    clock = new Date("2020-01-15T05:30:00Z");
    const before = await db().select({ id: channel.id }).from(channel);
    const busy = await newChannel("daily-busy");
    const busyScan = await trends.scan(busy); // already scanned today: not again
    const first = await trends.daily();
    // Every live channel with sources except `busy`; archived and source-less ones are not counted.
    const scans = await db()
      .select()
      .from(trendScan)
      .where(eq(trendScan.date, "2020-01-15"));
    expect(scans.filter((s) => s.channelId === busy)).toHaveLength(1);
    expect(first.started).toBe(scans.length - 1);
    expect(first.skipped).toBe(0);
    expect(before.length).toBeGreaterThan(first.started);
    // A second run the same day starts nothing.
    expect(await trends.daily()).toEqual({ started: 0, skipped: 0 });
    expect(busyScan.status).toBe("queued");
  });

  test("a channel that cannot be scanned is skipped, never fatal", async () => {
    clock = new Date("2020-01-16T05:30:00Z");
    const stuck = await newChannel("daily-stuck");
    await db()
      .insert(trendScan)
      .values({
        channelId: stuck,
        date: "2020-01-15",
        status: "running",
        input: {} as TrendScanInput,
      });
    const run = await trends.daily();
    expect(run.skipped).toBeGreaterThanOrEqual(1);
  });
});
