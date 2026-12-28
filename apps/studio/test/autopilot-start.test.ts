import { readdirSync, readFileSync } from "node:fs";
import { AutopilotOverview, DecisionPage } from "@media/schema";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { videoFinished as finished } from "../src/autopilot/outcomes.js";
import { INITIAL_COSTS, type Budget } from "../src/ai-limits/decision.js";
import { roomFor } from "../src/autopilot/ai-room.js";
import {
  startByItself,
  startedToday,
  type AiCheck,
  type MayStart,
} from "../src/autopilot/start.js";
import { runMigrations } from "../src/db/migrate.js";
import {
  autopilot,
  autopilotChannel,
  autopilotDecision,
  autopilotStart,
  channel,
  channelPosting,
  event,
  settings,
  step,
  trendScan,
  trendTopic,
  video,
} from "../src/db/schema.js";
import { buildServer, VideoService } from "../src/index.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import type { PipelineEvent } from "../src/notify/notifications.js";
import { PipelineService } from "../src/pipeline/service.js";
import { deleteChannel } from "./helpers/channels.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import { forgetJobs } from "./helpers/jobs.js";

// V14-2 (#397, FR-AP-2, FR-AP-3): the one way the Autopilot begins something,
// the daily maximum and the pause after failures.

const TOKEN = "start-token";
let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let jobs: JobService;
let pipeline: PipelineService;
let videos: VideoService;
let app: FastifyInstance;
let channelId: string;
const told: PipelineEvent[] = [];
const db = () => fresh.database.db;
const NOW = new Date("2027-01-06T12:00:00Z");
const room: AiCheck = () => null;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url);
  jobs = new JobService(db(), queue);
  jobs.onEvent((e) => told.push(e));
  await jobs.start();
  pipeline = new PipelineService(db(), jobs);
  videos = new VideoService(db(), pipeline);
  app = buildServer({
    db: db(),
    jobs,
    workerToken: TOKEN,
    claimWaitMs: 100,
    claimPollMs: 50,
  });
}, 60_000);
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});
beforeEach(async () => {
  await forgetJobs(db());
  await db().delete(video);
  await db().delete(channel);
  for (const t of [
    autopilotDecision,
    autopilotStart,
    autopilot,
    settings,
    event,
  ])
    await db().delete(t);
  told.length = 0;
  channelId = await newChannel("one");
});

async function newChannel(slug: string, timeZone?: string) {
  const [c] = await db()
    .insert(channel)
    .values({ ...channelInput(slug), name: slug })
    .returning();
  await db().insert(autopilotChannel).values({ channelId: c!.id, on: true });
  if (timeZone)
    await db()
      .insert(channelPosting)
      .values({
        channelId: c!.id,
        timeZone,
        hours: [{ time: "18:00", days: [1] }],
      });
  return c!.id;
}
const start = (id = channelId, now = NOW, ai = room, topicId?: string) =>
  startByItself(
    db(),
    { what: "video", channelId: id, now, ai, ...(topicId && { topicId }) },
    (may) =>
      videos.makeByItself(may, {
        title: "By itself",
        topic: { type: "text", text: "git" },
        topicId,
      }),
  );
const put = async (url: string, payload: object) => {
  const r = await app.inject({ method: "PUT", url, payload });
  expect(r.statusCode, r.body).toBe(200);
  return AutopilotOverview.parse(r.json());
};
const own = (what: string) => `/api/channels/${channelId}/autopilot${what}`;
const overview = async () =>
  AutopilotOverview.parse(
    (await app.inject({ method: "GET", url: "/api/autopilot" })).json(),
  );
/** Which Stop or pause the owner sees. */
const seen = async () => {
  const { stop, channels } = await overview();
  const its = channels.find((c) => c.channelId === channelId)!;
  return { stop: stop.at, channel: its.stoppedAt, pause: its.pausedAt };
};
const kinds = async () =>
  DecisionPage.parse(
    (await app.inject({ method: "GET", url: "/api/autopilot/log" })).json(),
  ).decisions.map((d) => d.kind);
const waitingJobs = async () =>
  (
    await db().execute(
      sql`select id from pgboss.job where name = 'media-jobs' and state = 'created'`,
    )
  ).rows.length;

describe("the only way it begins something", () => {
  test("a video, its first job, the count and the line in the log, together", async () => {
    const made = await start();
    expect(made).toMatchObject({ started: true });
    expect(await waitingJobs()).toBe(1);
    expect(await kinds()).toEqual(["video_started"]);
    expect(await db().select().from(autopilotStart)).toMatchObject([
      { channelId, startedAt: NOW, ended: null },
    ]);
    const [created] = await db()
      .select()
      .from(event)
      .where(eq(event.type, "video_created"));
    expect(created!.actor).toBe("system");
  });

  test("a start that goes wrong leaves nothing", async () => {
    await expect(
      startByItself(
        db(),
        { what: "video", channelId, now: NOW, ai: room },
        async (may) => {
          await videos.makeByItself(may, {
            title: "One",
            topic: { type: "text", text: "One" },
          });
          throw new Error("cut");
        },
      ),
    ).rejects.toThrow("cut");
    expect(await db().select().from(video)).toEqual([]);
    expect(await db().select().from(autopilotStart)).toEqual([]);
    expect(await waitingJobs()).toBe(0);
    expect(await kinds()).toEqual([]);
  });

  test("one permission is good for one video, and for no longer than its start", async () => {
    const make = (may: MayStart<"video">) =>
      videos.makeByItself(may, {
        title: "One",
        topic: { type: "text", text: "One" },
      });
    const ask = { what: "video", channelId, now: NOW, ai: room } as const;
    await expect(
      startByItself(db(), ask, async (may) => {
        await make(may);
        return make(may);
      }),
    ).rejects.toThrow("used up");
    expect(await db().$count(video)).toBe(0);
    expect(await db().$count(autopilotStart)).toBe(0);
    let kept!: MayStart<"video">;
    await expect(
      startByItself(db(), ask, (may) => {
        kept = may;
        throw new Error("cut");
      }),
    ).rejects.toThrow("cut");
    await expect(make(kept)).rejects.toThrow("used up");
    expect(await db().$count(video)).toBe(0);
  });

  test("the AI limits of #398 decide, with the share and the AIs of now", async () => {
    const at = NOW.getTime() - 60_000;
    const reading = (week: number, fiveHours = 0) => ({
      at,
      fiveHours: { used: fiveHours, reset: at + 3_600_000 },
      week: { used: week, reset: at + 86_400_000 },
    });
    const budget = (
      claude: ReturnType<typeof reading> | null,
      codex = claude,
    ): Budget => ({
      limits: { checkedAt: at, "claude-cli": claude, "codex-cli": codex },
      costs: INITIAL_COSTS,
      // The page's; the one that is locked counts.
      weekShare: 90,
      pausedUntil: null,
    });
    const asks = (b: Budget, now = NOW) => start(channelId, now, roomFor(b));
    expect(await asks(budget(null))).toMatchObject({ why: "limits_unknown" });
    expect(await asks(budget(reading(69)))).toMatchObject({
      why: "limits",
      until: new Date(at + 86_400_000),
    });
    expect(await asks(budget(reading(0, 95)))).toMatchObject({
      why: "limits",
      until: new Date(at + 3_600_000),
    });
    const dear = { fiveHours: 10, week: 80 };
    expect(
      await asks({
        ...budget(reading(0)),
        costs: { "claude-cli": dear, "codex-cli": dear },
      }),
    ).toMatchObject({ why: "week_share" });
    // Asked for long before the start: too old by then.
    expect(
      await asks(budget(reading(0)), new Date(at + 3_000_000)),
    ).toMatchObject({ why: "limits_unknown" });
    await db()
      .update(channel)
      .set({ agentOrder: ["claude-cli"] });
    expect((await asks(budget(reading(0), null))).started).toBe(true);
  });

  test("each brake refuses, says which, and starts nothing", async () => {
    const refuses = async (why: string, ai = room, id = channelId) => {
      const before = await db().$count(video);
      expect(await start(id, NOW, ai)).toMatchObject({ started: false, why });
      expect(await db().$count(video)).toBe(before);
    };
    await put("/api/autopilot/stop", { stopped: true });
    await refuses("stopped");
    await put("/api/autopilot/stop", {
      stopped: false,
      shown: (await seen()).stop,
    });
    await put(own("/stop"), { stopped: true });
    await refuses("stopped");
    const other = await newChannel("other");
    expect((await start(other)).started).toBe(true);
    await put(own("/stop"), {
      stopped: false,
      shown: (await seen()).channel,
    });
    await put(own(""), { on: false });
    await refuses("off");
    await put(own(""), { on: true });
    await db()
      .update(autopilotChannel)
      .set({ pausedAt: NOW })
      .where(eq(autopilotChannel.channelId, channelId));
    await refuses("paused");
    await put(own("/pause"), {
      paused: false,
      shown: (await seen()).pause,
    });
    const until = new Date("2027-01-06T15:00:00Z");
    let share = 0;
    await refuses("limits", ({ weekShare }) => {
      share = weekShare;
      return { why: "limits", until };
    });
    expect(share).toBe(70);
    await db().update(channel).set({ archivedAt: NOW });
    await refuses("no_channel");
    await refuses("no_channel", room, crypto.randomUUID());
  });

  test("work on topics obeys the same brakes, but takes none of the day's videos", async () => {
    const ask = () =>
      startByItself(
        db(),
        { what: "topics", channelId, now: NOW },
        async () => "searched",
      );
    await put("/api/autopilot", { dailyMax: 1 });
    await start();
    expect(await ask()).toEqual({ started: true, result: "searched" });
    expect((await overview()).forAll.dailyMax).toBe(1);
    await put("/api/autopilot/stop", { stopped: true });
    expect(await ask()).toEqual({ started: false, why: "stopped" });
  });

  test("a topic gives one video", async () => {
    const [scan] = await db()
      .insert(trendScan)
      .values({ channelId, date: "2027-01-06", input: {} as never })
      .returning();
    const [topic] = await db()
      .insert(trendTopic)
      .values({
        scanId: scan!.id,
        channelId,
        rank: 1,
        title: "One",
        url: "https://example.com/one",
        source: { type: "hacker_news" },
        signal: "",
        score: 91,
        why: "why",
        angle: "angle",
        keys: [],
      })
      .returning();
    expect((await start(channelId, NOW, room, topic!.id)).started).toBe(true);
    await expect(start(channelId, NOW, room, topic!.id)).rejects.toThrow(
      "already made",
    );
    expect(await db().$count(video)).toBe(1);
  });

  test("nothing in the Autopilot's own code goes around it", () => {
    const dir = new URL("../src/autopilot/", import.meta.url);
    const around =
      /\.(create|makeVideo|scan|enqueueStep|startStep|advance|send)\(|insert\(video\)/;
    for (const name of readdirSync(dir))
      expect(readFileSync(new URL(name, dir), "utf8"), name).not.toMatch(
        around,
      );
  });
});

describe("the daily maximum", () => {
  test("starts at the same moment never pass it, over all channels", async () => {
    const all = [channelId, await newChannel("two"), await newChannel("three")];
    for (const dailyMax of [1, 2, 3]) {
      await db().delete(autopilotStart);
      await put("/api/autopilot", { dailyMax });
      const got = await Promise.all(
        [...all, ...all, ...all].map((id) => start(id)),
      );
      expect(got.filter((r) => r.started)).toHaveLength(dailyMax);
      for (const r of got) if (!r.started) expect(r.why).toBe("daily_maximum");
      expect(await db().$count(autopilotStart)).toBe(dailyMax);
    }
  });

  test("a video or channel that is deleted still counts", async () => {
    const first = await start();
    expect((await start()).started).toBe(true);
    if (first.started)
      await app.inject({
        method: "DELETE",
        url: `/api/videos/${first.result.id}`,
      });
    const other = await newChannel("other");
    expect(await start(other)).toMatchObject({ why: "daily_maximum" });
    expect((await deleteChannel(app, channelId)).statusCode).toBeLessThan(300);
    expect(await start(other)).toMatchObject({ why: "daily_maximum" });
  });

  test("the day is the owner's, also when the clocks change", async () => {
    await put("/api/autopilot", { dailyMax: 1 });
    const paris = await newChannel("paris", "Europe/Paris");
    const days = [
      // A day of 23 hours, then one of 25.
      ["2027-03-27T23:00:00Z", "2027-03-28T21:59:00Z", "2027-03-28T22:00:00Z"],
      ["2027-10-30T22:00:00Z", "2027-10-31T22:59:00Z", "2027-10-31T23:00:00Z"],
    ].map((d) => d.map((t) => new Date(t)));
    for (const [first, last, next] of days) {
      expect((await start(paris, first)).started).toBe(true);
      expect(await start(paris, last)).toMatchObject({ why: "daily_maximum" });
      expect((await start(paris, next)).started).toBe(true);
    }
  });

  test("another channel, in another time zone, does not move the day", async () => {
    await put("/api/autopilot", { dailyMax: 1 });
    const paris = await newChannel("paris", "Europe/Paris");
    await newChannel("utc", "UTC");
    const [evening, night] = ["2027-01-05T23:40:00Z", "2027-01-06T00:10:00Z"];
    expect((await start(paris, new Date(evening))).started).toBe(true);
    const refused = { started: false, why: "daily_maximum" };
    expect(await start(paris, new Date(night))).toMatchObject(refused);
    await newChannel("utc-2", "UTC");
    expect(await start(paris, new Date(night))).toMatchObject(refused);
    expect(await startedToday(db(), new Date(night))).toEqual({
      day: "2027-01-06",
      timeZone: "Europe/Paris",
      started: 1,
    });
  });

  test("what the owner starts is never blocked and does not count; the page can say so", async () => {
    await put("/api/autopilot", { dailyMax: 1 });
    const by = () =>
      videos.create({
        channelId,
        title: "By hand",
        topic: { type: "text", text: "git" },
      });
    await by();
    expect((await start(channelId, new Date())).started).toBe(true);
    await by();
    expect((await overview()).today).toMatchObject({ started: 1, byHand: 2 });
  });
});

describe("three failures in a row", () => {
  /** A video of the Autopilot whose research ends like this. */
  async function ends(
    how: { reason: string; detail?: string; cause?: string } | "expired",
  ) {
    await db().delete(autopilotStart).where(eq(autopilotStart.ended, "done"));
    const r = await start(channelId, new Date(Date.now() - 86_400_000 * n++));
    if (!r.started) throw new Error(r.why);
    return failsNow(r.result.id, how);
  }
  let n = 0;
  async function failsNow(
    id: string,
    how: { reason: string; detail?: string; cause?: string } | "expired",
  ) {
    const row = (
      await db()
        .select()
        .from(step)
        .where(eq(step.videoId, id))
        .orderBy(sql`${step.version} desc`)
    ).find((s) => s.kind === "research")!;
    if (how === "expired")
      await jobs.retriesExhausted({ stepId: row.id, stepVersion: row.version });
    else {
      const job = await jobs.claim({ waitMs: 3_000, pollMs: 20 });
      // A cause ends it at once, as the last of its own tries does.
      await jobs.fail(job!.id, { detail: "", cause: "bad_input", ...how });
    }
    return id;
  }
  const its = async () =>
    (await overview()).channels.find((c) => c.channelId === channelId)!;

  test("pause the channel, say so once, and hold until the owner says so", async () => {
    n = 0;
    await ends({ reason: "error" });
    await ends({ reason: "invalid_output" });
    expect(await its()).toMatchObject({ failures: 2, pausedAt: null });
    await ends({ reason: "timeout" });
    expect(await its()).toMatchObject({ failures: 3, on: true });
    expect((await its()).pausedAt).not.toBeNull();
    expect((await kinds()).slice(0, 2)).toEqual(["paused", "video_failed"]);
    expect(told.filter((e) => e.type === "autopilot_paused")).toEqual([
      { type: "autopilot_paused", name: "one", failures: 3 },
    ]);
    const centre = await app.inject({
      method: "GET",
      url: "/api/notifications",
    });
    expect(centre.body).toContain("autopilot_paused");

    const later = new Date(Date.now() + 5 * 86_400_000);
    expect(await start(channelId, later)).toMatchObject({ why: "paused" });
    // Another channel goes on, and the end of a Stop is no end of a pause.
    expect((await start(await newChannel("other"), later)).started).toBe(true);
    await put("/api/autopilot/stop", { stopped: true });
    await put("/api/autopilot/stop", {
      stopped: false,
      shown: (await seen()).stop,
    });
    expect((await its()).pausedAt).not.toBeNull();
    const again = await put(own("/pause"), {
      paused: false,
      shown: (await seen()).pause,
    });
    expect(again.channels.find((c) => c.channelId === channelId)).toMatchObject(
      { failures: 0, pausedAt: null },
    );
    expect((await start(channelId, later)).started).toBe(true);
  });

  test("a limit, sleep, no internet, the owner's cancel and No are none", async () => {
    n = 0;
    await ends("expired");
    await ends({ reason: "error", detail: "getaddrinfo ENOTFOUND api" });
    const cancelled = await start(channelId, new Date("2026-01-01T12:00:00Z"));
    if (!cancelled.started) throw new Error(cancelled.why);
    const running = (
      await db()
        .select()
        .from(step)
        .where(eq(step.videoId, cancelled.result.id))
    ).find((s) => s.kind === "research")!;
    await pipeline.cancel(running.id);
    expect((await its()).failures).toBe(0);
    await forgetJobs(db());
    const limited = await start(channelId, new Date("2026-02-01T12:00:00Z"));
    expect(limited.started).toBe(true);
    const job = await jobs.claim({ waitMs: 3_000, pollMs: 20 });
    await jobs.fail(job!.id, {
      reason: "usage_limit",
      detail: "",
      retryAt: new Date(Date.now() + 60_000).toISOString(),
    });
    expect((await its()).failures).toBe(0);
  });

  test("one video counts once, and a finished one sets the count back", async () => {
    n = 0;
    const id = await ends({ reason: "error" });
    const retry = async () => {
      const row = (
        await db()
          .select()
          .from(step)
          .where(eq(step.videoId, id))
          .orderBy(sql`${step.version} desc`)
      ).find((s) => s.kind === "research")!;
      await pipeline.retry(row.id);
    };
    await retry();
    await failsNow(id, { reason: "error" });
    expect((await its()).failures).toBe(1);
    await ends({ reason: "error" });
    expect((await its()).failures).toBe(2);
    await db().transaction((tx) => finished(tx, id));
    expect((await its()).failures).toBe(0);
  });

  test("the owner finishes the third one: nothing in a row, and still paused", async () => {
    n = 0;
    await ends({ reason: "error" });
    await ends({ reason: "error" });
    const id = await ends({ reason: "error" });
    const { pausedAt } = await its();
    expect(pausedAt).not.toBeNull();
    await db().transaction((tx) => finished(tx, id));
    expect(await its()).toMatchObject({ failures: 0, pausedAt });
    expect(await start(channelId, new Date("2026-01-01T12:00:00Z"))).toEqual({
      started: false,
      why: "paused",
    });
  });

  test("switched off and on again, it counts anew", async () => {
    await db().update(autopilotChannel).set({ failures: 3, pausedAt: NOW });
    await put(own(""), { settings: { floor: 80 } });
    expect((await its()).pausedAt).not.toBeNull();
    await put(own(""), { on: false });
    await put(own(""), { on: true });
    expect(await its()).toMatchObject({ failures: 0, pausedAt: null });
  });

  test("a video of the owner that fails changes nothing", async () => {
    const v = await videos.create({
      channelId,
      title: "By hand",
      topic: { type: "text", text: "git" },
    });
    await failsNow(v.id, { reason: "error" });
    expect((await its()).failures).toBe(0);
  });
});
