import {
  ClaimedJob,
  EventPage,
  Notifications,
  NotificationsCleared,
  StudioStatus,
  VideoDetail,
  VideoList,
  type EventType,
  type StepKind,
} from "@media/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { recordEvent } from "../src/activity/events.js";
import { OFFLINE_AFTER_MS, studioStatus } from "../src/activity/runs.js";
import { buildServer } from "../src/index.js";
import { runMigrations } from "../src/db/migrate.js";
import { channel, event, jobRun, trendScan } from "../src/db/schema.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { TrendService } from "../src/trends/service.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

// V12-05a Done when: events with a time and an actor and no secret, prompt or
// presigned URL; the workers and their jobs; cancelling a job (PRD FR-UI-3,
// FR-UI-4, FR-PL-10, FR-NT-2).
const TOKEN = "test-worker-token";
const auth = { authorization: `Bearer ${TOKEN}` };
const MAC = { runtime: "macos-gpu", commit: "fdffb16" };
const SECRET =
  "https://r2.example.org/media/take.wav?X-Amz-Signature=deadbeef token=s3cr3t";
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
  const trends = new TrendService(db(), queue);
  const jobs = new JobService(db(), queue, undefined, trends);
  await jobs.start();
  app = buildServer({
    db: db(),
    jobs,
    trends,
    workerToken: TOKEN,
    claimWaitMs: 300,
    claimPollMs: 50,
  });
  channelId = await newChannel("activity");
}, 60_000);

afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

async function newChannel(slug: string) {
  const [c] = await db()
    .insert(channel)
    .values({
      ...channelInput(slug),
      topicSources: [{ type: "hacker_news" }],
      topicBrief: "Terminal tips.",
    })
    .returning({ id: channel.id });
  return c!.id;
}

const get = (url: string) => app.inject({ method: "GET", url });
const post = (url: string, payload: object = {}) =>
  app.inject({ method: "POST", url, headers: auth, payload });
const status = async () =>
  StudioStatus.parse((await get("/api/status")).json());
const inbox = async () =>
  Notifications.parse((await get("/api/notifications")).json());
const eventsOf = async (videoId: string) =>
  EventPage.parse((await get(`/api/events?videoId=${videoId}`)).json()).events;
const types = async (videoId: string): Promise<EventType[]> =>
  (await eventsOf(videoId)).map((e) => e.type).reverse();
const detail = async (id: string) =>
  VideoDetail.parse((await get(`/api/videos/${id}`)).json());
const latest = (v: VideoDetail, kind: StepKind) =>
  v.steps.filter((s) => s.kind === kind).at(-1)!;

async function newVideo(title: string) {
  const r = await post("/api/videos", {
    channelId,
    title,
    topic: { type: "text", text: "git aliases" },
  });
  const videoId = r.json().id as string;
  return { videoId, stepId: latest(await detail(videoId), "research").id };
}

/** Claims as the Mac worker until the wanted job comes up. */
async function claimFor(
  id: string,
  worker: object | undefined = MAC,
): Promise<ClaimedJob> {
  for (let i = 0; i < 40; i += 1) {
    const r = await post("/api/worker/jobs/claim", worker && { worker });
    if (r.statusCode !== 200) continue;
    const job = ClaimedJob.parse(r.json().job);
    if (Object.values(job).includes(id)) return job;
  }
  throw new Error(`no job for ${id}`);
}
async function complete(job: ClaimedJob) {
  const r = await post(`/api/worker/jobs/${job.id}/complete`, {
    output: brief,
    assetIds: [],
  });
  expect(r.statusCode, r.body).toBe(200);
}
const beat = (job: ClaimedJob, body: object = {}) =>
  post(`/api/worker/jobs/${job.id}/heartbeat`, body);

describe("events (FR-UI-4)", () => {
  test("a video's story: who did what, when, on which step", async () => {
    const { videoId, stepId } = await newVideo("Story");
    const job = await claimFor(stepId);
    await beat(job, { progress: { phase: "working", agent: "codex-cli" } });
    await complete(job);
    await post(`/api/steps/${stepId}/gate`, { action: "approve" });
    const events = (await eventsOf(videoId)).reverse();
    expect(events.map((e) => [e.type, e.actor, e.agent, e.stepKind])).toEqual([
      ["video_created", "owner", null, null],
      ["job_started", "worker", null, "research"],
      ["gate_opened", "agent", "codex-cli", "research"],
      ["step_approved", "owner", null, "research"],
    ]);
    for (const e of events) {
      expect(Date.now() - Date.parse(e.at)).toBeLessThan(60_000);
      expect(e).toMatchObject({ channelId, videoTitle: "Story" });
    }
  });

  test("an error, a comment and a rejection reason never reach an event (NFR-5)", async () => {
    const { videoId, stepId } = await newVideo("Secrets");
    let job = await claimFor(stepId);
    await post(`/api/worker/jobs/${job.id}/fail`, {
      reason: "error",
      detail: SECRET,
    });
    job = await claimFor(stepId);
    await complete(job);
    await post(`/api/steps/${stepId}/gate`, {
      action: "regenerate",
      comment: SECRET,
    });
    const second = latest(await detail(videoId), "research");
    job = await claimFor(second.id);
    await complete(job);
    const rejected = await post(`/api/steps/${second.id}/gate`, {
      action: "reject",
      reason: SECRET,
    });
    expect(rejected.statusCode).toBe(200);
    expect(await types(videoId)).toEqual([
      "video_created",
      "job_started",
      "attempt_failed",
      "job_started",
      "gate_opened",
      "step_regenerated",
      "job_started",
      "gate_opened",
      "video_rejected",
    ]);
    const stored = JSON.stringify(await db().select().from(event));
    for (const leak of [
      "http",
      "Signature",
      "s3cr3t",
      "aliases that",
      "30 times",
    ])
      expect(stored).not.toContain(leak);
  });

  test("an event refuses a detail that is not on the list", async () => {
    await expect(
      recordEvent(db(), {
        type: "step_failed",
        actor: "system",
        data: { detail: SECRET } as never,
      }),
    ).rejects.toThrow(/detail/);
  });

  test("filtered by channel and paged, newest first", async () => {
    const other = await newChannel("activity-pages");
    for (let bytes = 1; bytes <= 5; bytes += 1)
      await recordEvent(db(), {
        type: "storage_high",
        actor: "system",
        channelId: other,
        data: { bytes },
      });
    const page = async (query: string) =>
      EventPage.parse(
        (await get(`/api/events?channelId=${other}&${query}`)).json(),
      );
    const first = await page("limit=2");
    expect(first.events.map((e) => e.data.bytes)).toEqual([5, 4]);
    const second = await page(`limit=2&before=${first.next}`);
    expect(second.events.map((e) => e.data.bytes)).toEqual([3, 2]);
    const last = await page(`limit=2&before=${second.next}`);
    expect(last.events.map((e) => e.data.bytes)).toEqual([1]);
    expect(last.next).toBeNull();
    expect((await get("/api/events?limit=0")).statusCode).toBe(422);
  });

  test("turning global auto on is recorded once, with who and what", async () => {
    const put = (on: boolean) =>
      app.inject({
        method: "PUT",
        url: "/api/settings",
        payload: { globalAuto: on },
      });
    for (const on of [true, true, false])
      expect((await put(on)).statusCode).toBe(200);
    const { events } = EventPage.parse((await get("/api/events")).json());
    expect(
      events
        .filter((e) => e.type === "global_auto_changed")
        .map((e) => [e.actor, e.data.on]),
    ).toEqual([
      ["owner", false],
      ["owner", true],
    ]);
  });
});

describe("notifications (FR-NT-2)", () => {
  test("a gate is unread until the owner acts on it", async () => {
    const { videoId, stepId } = await newVideo("Gate news");
    const job = await claimFor(stepId);
    const before = (await inbox()).unread;
    await complete(job);
    const opened = await inbox();
    expect(opened.unread).toBe(before + 1);
    expect(opened.events[0]).toMatchObject({
      type: "gate_opened",
      videoId,
      read: false,
    });
    // An activity that asks nothing of the owner is not a notification.
    expect(opened.events.map((e) => e.type)).not.toContain("job_started");
    await post(`/api/steps/${stepId}/gate`, { action: "approve" });
    const after = await inbox();
    expect(after.unread).toBe(before);
    expect(after.events[0]).toMatchObject({ videoId, read: true });
  });

  test("marked read one by one, or all up to the newest one seen", async () => {
    const high = (bytes: number) =>
      recordEvent(db(), {
        type: "storage_high",
        actor: "system",
        data: { bytes },
      });
    for (const n of [1, 2, 3]) await high(n);
    const { unread, events } = await inbox();
    const one = Notifications.parse(
      (await post("/api/notifications/read", { id: events[1]!.id })).json(),
    );
    expect(one.unread).toBe(unread - 1);
    expect(one.events.slice(0, 3).map((e) => e.read)).toEqual([
      false,
      true,
      false,
    ]);
    await high(4); // arrives after the owner's page was loaded
    const all = Notifications.parse(
      (await post("/api/notifications/read", { upTo: events[0]!.id })).json(),
    );
    expect(all.unread).toBe(1);
    expect(all.events[0]!.data.bytes).toBe(4);
    expect((await post("/api/notifications/read", {})).statusCode).toBe(422);
  });

  test("cleared up to the newest one seen, kept in the log, and brought back as they were", async () => {
    const high = (bytes: number) =>
      recordEvent(db(), {
        type: "storage_high",
        actor: "system",
        data: { bytes },
      });
    for (const n of [11, 12]) await high(n);
    const before = await inbox();
    await post("/api/notifications/read", { id: before.events[1]!.id });
    await high(13); // arrives after the owner's page was loaded
    const cleared = NotificationsCleared.parse(
      (
        await post("/api/notifications/clear", { upTo: before.events[0]!.id })
      ).json(),
    );
    expect(cleared.unread).toBe(1);
    expect(cleared.events.map((e) => e.data.bytes)).toEqual([13]);
    const log = EventPage.parse((await get("/api/events?limit=3")).json());
    expect(log.events.map((e) => e.data.bytes)).toEqual([13, 12, 11]);

    const back = Notifications.parse(
      (
        await post("/api/notifications/restore", {
          clearedAt: cleared.clearedAt,
        })
      ).json(),
    );
    expect(back.events.slice(0, 3).map((e) => [e.data.bytes, e.read])).toEqual([
      [13, false],
      [12, false],
      [11, true],
    ]);
    expect(back.unread).toBe(before.unread); // one read, one new
    for (const path of ["clear", "restore"])
      expect((await post(`/api/notifications/${path}`, {})).statusCode).toBe(
        422,
      );
  });
});

describe("status (FR-UI-3, FR-PL-10)", () => {
  test("a job from the queue to its result, and the worker that has it", async () => {
    const { videoId, stepId } = await newVideo("Status");
    const mine = async () =>
      (await status()).jobs.find((j) => j.videoId === videoId);
    expect(await mine()).toMatchObject({
      state: "queued",
      kind: "research",
      videoTitle: "Status",
      startedAt: null,
      phase: null,
    });
    const job = await claimFor(stepId);
    expect(await mine()).toMatchObject({ state: "running", attempt: 1 });
    await beat(job, { progress: { phase: "working", agent: "claude-cli" } });
    expect(await mine()).toMatchObject({
      phase: "working",
      agent: "claude-cli",
      percent: null,
    });
    // What it reads, as far as the agent says it; then the other one takes over.
    await beat(job, {
      progress: {
        phase: "reading",
        agent: "claude-cli",
        site: "git-scm.com",
        pages: 2,
      },
    });
    expect(await mine()).toMatchObject({
      phase: "reading",
      site: "git-scm.com",
      pages: 2,
      tookOverFrom: null,
    });
    await beat(job, {
      progress: {
        phase: "working",
        agent: "codex-cli",
        tookOverFrom: "claude-cli",
      },
    });
    expect(await mine()).toMatchObject({
      agent: "codex-cli",
      tookOverFrom: "claude-cli",
      site: null,
      pages: null,
    });
    await beat(job, { progress: { phase: "rendering", percent: 42 } });
    expect(await mine()).toMatchObject({
      phase: "rendering",
      percent: 42,
      tookOverFrom: "claude-cli",
    });
    // A heartbeat without news keeps what is known.
    await beat(job);
    expect(await mine()).toMatchObject({ phase: "rendering", percent: 42 });
    expect((await status()).workers[0]).toMatchObject({
      id: "macos-gpu",
      commit: "fdffb16",
      state: "busy",
    });
    await complete(job);
    expect(await mine()).toBeUndefined();
  });

  test("details this Studio does not know are dropped, never the call", async () => {
    const { stepId } = await newVideo("Newer worker");
    const job = await claimFor(stepId, { runtime: "quantum", commit: 7 });
    const r = await beat(job, { progress: { phase: "dreaming" } });
    expect(r.statusCode).toBe(200);
    const s = await status();
    expect(s.jobs.find((j) => j.stepId === stepId)).toMatchObject({
      state: "running",
      phase: null,
    });
    expect(s.workers.find((w) => w.id === "unknown")).toMatchObject({
      runtime: null,
      commit: null,
    });
  });

  test("a silent worker is offline and its job waits again; it is forgotten after a week", async () => {
    const { stepId } = await newVideo("Silence");
    await claimFor(stepId);
    const at = (ms: number) => studioStatus(db(), Date.now() + ms);
    const mac = (s: StudioStatus) =>
      s.workers.find((w) => w.id === "macos-gpu");
    expect(mac(await at(0))!.state).toBe("busy");
    expect(mac(await at(OFFLINE_AFTER_MS + 1_000))!.state).toBe("offline");
    const lost = (await at(121_000)).jobs.find((j) => j.stepId === stepId);
    expect(lost).toMatchObject({ state: "queued", startedAt: null });
    expect(mac(await at(8 * 86_400_000))).toBeUndefined();
  });

  test("an idle worker is known by its claims", async () => {
    await db().delete(jobRun);
    await post(`/api/worker/jobs/claim`, { worker: { runtime: "linux-cpu" } });
    const s = await status();
    expect(s.workers.find((w) => w.id === "linux-cpu")!.state).not.toBe(
      "offline",
    );
  });

  test("a paused step says until when", async () => {
    const { videoId, stepId } = await newVideo("Paused");
    const job = await claimFor(stepId);
    const retryAt = new Date(Date.now() + 3_600_000).toISOString();
    await post(`/api/worker/jobs/${job.id}/fail`, {
      reason: "usage_limit",
      detail: "every agent is limited",
      retryAt,
    });
    expect(
      (await status()).jobs.find((j) => j.videoId === videoId),
    ).toMatchObject({ state: "paused", retryAt, attempt: null });
    expect((await inbox()).events[0]).toMatchObject({
      type: "usage_limit",
      videoId,
      data: { retryAt },
    });
    // Until it is stopped, no agent's job starts (V12-61).
    expect((await post(`/api/steps/${stepId}/cancel`)).statusCode).toBe(200);
  });

  test("the video list says the step each video is at (FR-UI-3)", async () => {
    const { videoId, stepId } = await newVideo("Listed");
    const row = async () =>
      VideoList.parse((await get("/api/videos")).json()).find(
        (v) => v.id === videoId,
      )!;
    const before = (await row()).step!;
    expect(before).toEqual({
      id: stepId,
      kind: "research",
      version: 1,
      status: "running",
      failure: null,
      since: expect.any(String),
    });
    await post(`/api/steps/${stepId}/cancel`);
    const after = (await row()).step!;
    expect(after).toMatchObject({ status: "failed", failure: "cancelled" });
    // Since when the owner is waited for: the Inbox shows it.
    expect(Date.parse(after.since)).toBeGreaterThan(Date.parse(before.since));
  });
});

describe("cancelling a job (FR-PL-10)", () => {
  test("a running job: the worker is told to stop, and a retry starts it again", async () => {
    const { videoId, stepId } = await newVideo("Cancel running");
    const job = await claimFor(stepId);
    expect((await beat(job)).statusCode).toBe(200);
    const r = await post(`/api/steps/${stepId}/cancel`);
    expect(r.statusCode).toBe(200);
    const cancelled = latest(VideoDetail.parse(r.json()), "research");
    expect(cancelled).toMatchObject({
      status: "failed",
      failure: { reason: "cancelled" },
    });
    expect((await beat(job)).statusCode).toBe(409);
    // A result that still comes back changes nothing.
    await complete(job);
    expect(latest(await detail(videoId), "research").status).toBe("failed");
    expect(
      (await status()).jobs.find((j) => j.videoId === videoId),
    ).toBeUndefined();

    expect((await post(`/api/steps/${stepId}/retry`)).statusCode).toBe(200);
    const again = latest(await detail(videoId), "research");
    expect(again).toMatchObject({ version: 2, status: "running" });
    const second = await claimFor(again.id);
    expect(second.id).not.toBe(job.id);
    expect(await types(videoId)).toEqual([
      "video_created",
      "job_started",
      "step_cancelled",
      "step_retried",
      "job_started",
    ]);
  });

  test("a job no worker has yet, and a paused one, never start", async () => {
    const queued = await newVideo("Cancel queued");
    const paused = await newVideo("Cancel paused");
    const job = await claimFor(paused.stepId);
    // The queued one was claimed on the way: it is lost again, as after a crash.
    await post(`/api/worker/jobs/${job.id}/fail`, {
      reason: "usage_limit",
      detail: "limited",
      retryAt: new Date(Date.now() + 1_000).toISOString(),
    });
    const waiting = await newVideo("Cancel waiting");
    for (const { stepId } of [queued, paused, waiting]) {
      expect((await post(`/api/steps/${stepId}/cancel`)).statusCode).toBe(200);
      expect((await post(`/api/steps/${stepId}/cancel`)).statusCode).toBe(409);
    }
    await new Promise((r) => setTimeout(r, 1_500));
    const next = await newVideo("After the cancelled ones");
    const claimed: string[] = [];
    while (!claimed.includes(next.stepId)) {
      const r = await post("/api/worker/jobs/claim", { worker: MAC });
      if (r.statusCode === 200) claimed.push(r.json().job.stepId);
    }
    for (const { stepId } of [queued, paused, waiting])
      expect(claimed).not.toContain(stepId);
  });

  test("a gate has no job to cancel", async () => {
    const { videoId } = await newVideo("Cancel gate");
    const topic = latest(await detail(videoId), "topic");
    expect((await post(`/api/steps/${topic.id}/cancel`)).statusCode).toBe(409);
  });

  test("a trend scan: stopped, and a new one can start", async () => {
    const id = await newChannel("activity-scan");
    const scan = async () =>
      (await post(`/api/channels/${id}/topics/scan`)).json().id as string;
    const scanId = await scan();
    const job = await claimFor(scanId);
    await beat(job, { progress: { phase: "sources" } });
    expect(
      (await status()).jobs.find((j) => j.scanId === scanId),
    ).toMatchObject({
      kind: "trend_scan",
      state: "running",
      phase: "sources",
      videoId: null,
    });
    const r = await post(`/api/scans/${scanId}/cancel`);
    expect(r.json()).toMatchObject({ status: "failed" });
    expect((await beat(job)).statusCode).toBe(409);
    expect((await post(`/api/scans/${scanId}/cancel`)).statusCode).toBe(409);
    expect((await post(`/api/scans/${channelId}/cancel`)).statusCode).toBe(404);
    const queued = await scan();
    expect((await post(`/api/scans/${queued}/cancel`)).statusCode).toBe(200);
    const [row] = await db()
      .select()
      .from(trendScan)
      .where(eq(trendScan.id, queued));
    expect(row!.failure!.reason).toBe("cancelled");
    const { events } = EventPage.parse(
      (await get(`/api/events?channelId=${id}`)).json(),
    );
    expect(events.map((e) => e.type)).toEqual([
      "scan_cancelled",
      "scan_started",
      "scan_cancelled",
      "scan_started",
    ]);
  });
});
