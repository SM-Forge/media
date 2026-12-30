import {
  ChannelDiscovery,
  DEFAULT_DISCOVERY,
  type DiscoveryPreferences,
} from "@media/schema";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { runMigrations } from "../src/db/migrate.js";
import {
  channel,
  channelPosting,
  settings,
  trendScan,
} from "../src/db/schema.js";
import { JobQueue } from "../src/jobs/queue.js";
import { DiscoveryService } from "../src/trends/preferences.js";
import { TrendService } from "../src/trends/service.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

// V15-02 Done when (#440): each channel's daily search at its local hour, once;
// the Studio's schedule and "off" as before; Stop, scans by hand, restarts.

const CRON = "30 5 * * *";
let clock: Date;
let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let trends: TrendService;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url);
  await queue.start();
  trends = new TrendService(fresh.database.db, queue, () => clock);
}, 60_000);
afterAll(async () => {
  await queue?.stop();
  await fresh?.drop();
});

const db = () => fresh.database.db;
beforeEach(async () => {
  await db().delete(channel);
  await db().delete(settings);
  clock = new Date("2027-01-10T05:00:00Z"); // 06:00 in Paris
});

const discovery = (cron: string | null = CRON) =>
  new DiscoveryService(db(), cron, () => clock);

async function newChannel(
  own?: Partial<DiscoveryPreferences>,
  timeZone = "Europe/Paris",
) {
  const [c] = await db()
    .insert(channel)
    .values({
      ...channelInput(`c-${randomUUID().slice(0, 8)}`),
      topicSources: [{ type: "hacker_news" }],
      createdAt: new Date("2027-01-01T00:00:00Z"),
    })
    .returning();
  await db().insert(channelPosting).values({ channelId: c!.id, timeZone });
  if (own)
    await discovery().save(c!.id, {
      ...DEFAULT_DISCOVERY,
      dailyScan: true,
      scanTime: "06:00",
      ...own,
    });
  return c!.id;
}
const scans = (channelId: string) =>
  db().select().from(trendScan).where(eq(trendScan.channelId, channelId));
const end = (channelId: string) =>
  db()
    .update(trendScan)
    .set({ status: "done" })
    .where(eq(trendScan.channelId, channelId));
const started = async () => (await trends.scheduled()).started;
const at = (iso: string) => (clock = new Date(iso));
const stop = (stoppedAt: Date | null) =>
  db()
    .insert(settings)
    .values({ id: 1, stoppedAt, postingStopped: stoppedAt !== null })
    .onConflictDoUpdate({
      target: settings.id,
      set: { stoppedAt, postingStopped: stoppedAt !== null },
    });

describe("a channel's own schedule", () => {
  test("once per local day, at its hour, dated there; the Studio's run leaves it alone", async () => {
    const id = await newChannel({ scanTime: "00:30", resultLimit: 3 });
    at("2027-01-10T23:29:00Z");
    await db()
      .insert(trendScan)
      .values({
        channelId: id,
        date: "2027-01-10",
        status: "done",
        input: {} as never,
      });
    expect(await started()).toBe(0);
    at("2027-01-10T23:30:00Z");
    expect(await trends.daily()).toEqual({ started: 0, skipped: 0 });
    expect(await started()).toBe(1);
    const scan = (await scans(id)).find((s) => s.date === "2027-01-11")!;
    expect(scan.input).toMatchObject({ date: "2027-01-11", resultLimit: 3 });
    const jobs = await queue.boss.findJobs("media-jobs", {
      data: { scanId: scan.id },
    });
    expect(jobs).toHaveLength(1);
    await end(id);
    expect(await started()).toBe(0);
    at("2027-01-11T23:30:00Z");
    expect(await started()).toBe(1);
  });

  test("two at once start one", async () => {
    const id = await newChannel({});
    const other = new TrendService(db(), queue, () => clock);
    const runs = await Promise.all([
      trends.scheduled(),
      other.scheduled(),
      trends.scheduled(),
    ]);
    expect(runs.map((r) => r.started).sort()).toEqual([0, 0, 1]);
    expect(await scans(id)).toHaveLength(1);
  });

  test("off, and a scan by hand that day, start none; after a restart it is caught up", async () => {
    const off = await newChannel({ dailyScan: false });
    const byHand = await newChannel({});
    at("2027-01-10T04:00:00Z");
    await trends.scan(byHand);
    await end(byHand);
    const slept = await newChannel({});
    at("2027-01-10T20:00:00Z");
    expect(await started()).toBe(1);
    expect(await scans(off)).toHaveLength(0);
    expect(await scans(byHand)).toHaveLength(1);
    expect(await scans(slept)).toHaveLength(1);
  });

  test("a Stop holds it, and it runs after", async () => {
    const id = await newChannel({});
    await stop(clock);
    expect(await trends.scheduled()).toEqual({
      started: 0,
      skipped: 1,
      faults: [],
    });
    expect((await discovery().get(id)).nextScan.state).toBe("stopped");
    await stop(null);
    expect((await discovery().get(id)).nextScan.state).toBe("due");
    expect(await started()).toBe(1);
  });

  test("a queue that refuses leaves nothing behind, and the next minute tries again", async () => {
    const id = await newChannel({});
    const broken = new TrendService(
      db(),
      {
        send: () => Promise.reject(new Error("queue down")),
        cancel: async () => {},
      },
      () => clock,
    );
    const run = await broken.scheduled();
    expect([run.started, run.skipped, run.faults.length]).toEqual([0, 1, 1]);
    expect(await scans(id)).toHaveLength(0);
    expect(await started()).toBe(1);
  });

  test("a change of zone or hour gives no second search of the same day", async () => {
    const id = await newChannel({});
    expect(await started()).toBe(1);
    // As the database's clock would have written it.
    await db()
      .update(trendScan)
      .set({ status: "done", createdAt: clock })
      .where(eq(trendScan.channelId, id));
    at("2027-01-10T16:00:00Z");
    await discovery().save(id, {
      ...DEFAULT_DISCOVERY,
      dailyScan: true,
      scanTime: "16:30",
    });
    expect(await started()).toBe(0);
    // 13:30 of the 10th in Tokyo; on its calendar it is the 11th now.
    await db()
      .update(channelPosting)
      .set({ timeZone: "Asia/Tokyo" })
      .where(eq(channelPosting.channelId, id));
    await discovery().save(id, {
      ...DEFAULT_DISCOVERY,
      dailyScan: true,
      scanTime: "00:00",
    });
    expect(await started()).toBe(1);
    expect((await scans(id)).map((s) => s.date).sort()).toEqual([
      "2027-01-10",
      "2027-01-11",
    ]);
  });
});

describe("the Studio's schedule", () => {
  test("only channels without their own; a restart catches it up once, not for a newer channel", async () => {
    const id = await newChannel();
    const back = await newChannel({ studioSchedule: true });
    const own = await newChannel({ scanTime: "23:00" });
    const late = await newChannel();
    await db()
      .update(channel)
      .set({ createdAt: new Date("2027-01-10T08:00:00Z") })
      .where(eq(channel.id, late));
    at("2027-01-10T05:29:00Z");
    expect((await trends.catchUp(CRON)).started).toBe(0);
    at("2027-01-10T09:00:00Z");
    expect(await started()).toBe(0);
    expect((await trends.catchUp(null)).started).toBe(0);
    expect((await trends.catchUp("0 6 * * 1")).started).toBe(0);
    expect((await trends.catchUp(CRON)).started).toBe(2);
    expect((await trends.catchUp(CRON)).started).toBe(0);
    for (const [c, n] of [
      [id, 1],
      [back, 1],
      [own, 0],
      [late, 0],
    ] as const)
      expect(await scans(c)).toHaveLength(n);
    expect((await scans(id))[0]!.input.resultLimit).toBeUndefined();
  });

  test("going back to it keeps the other preferences", async () => {
    const id = await newChannel({ resultLimit: 4, eligibleDays: 3 });
    const { preferences } = await discovery().get(id);
    const saved = ChannelDiscovery.parse(
      await discovery().save(id, { ...preferences, studioSchedule: true }),
    );
    expect(saved).toMatchObject({
      configured: true,
      preferences: {
        studioSchedule: true,
        dailyScan: true,
        scanTime: "06:30",
        resultLimit: 4,
        eligibleDays: 3,
      },
      nextScan: { state: "scheduled", at: "2027-01-10T05:30:00.000Z" },
    });
    expect((await discovery(null).get(id)).nextScan.state).toBe("off");
    expect((await discovery("0 6 * * 1").get(id)).nextScan.state).toBe(
      "custom",
    );
  });
});

test("the next and the last search are told", async () => {
  const id = await newChannel({ scanTime: "18:00" });
  await trends.scan(id);
  let told = ChannelDiscovery.parse(await discovery().get(id));
  // The scan by hand stands for today's.
  expect(told.nextScan).toEqual({
    state: "scheduled",
    at: "2027-01-11T17:00:00.000Z",
  });
  expect(told.lastScan).toMatchObject({ status: "queued", endedAt: null });
  await db()
    .update(trendScan)
    .set({ status: "failed", failure: { reason: "error", detail: "no net" } })
    .where(and(eq(trendScan.channelId, id)));
  told = ChannelDiscovery.parse(await discovery().get(id));
  expect(told.lastScan).toMatchObject({
    status: "failed",
    topics: 0,
    failure: { detail: "no net" },
  });
  expect(told.lastScan!.endedAt).not.toBeNull();
  await db().update(channel).set({ topicSources: [] });
  expect((await discovery().get(id)).nextScan.state).toBe("no_sources");
});
