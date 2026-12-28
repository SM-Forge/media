import { CalendarService } from "../src/calendar/service.js";
import { type AutopilotChanges } from "@media/schema";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, afterAll, test, expect, vi } from "vitest";
import { INITIAL_COSTS, type Budget } from "../src/ai-limits/decision.js";
import { plan, DAY, week } from "../src/autopilot/plan.js";
import { factsOf, capacity } from "../src/autopilot/plan-facts.js";
import { Planner } from "../src/autopilot/planner.js";
import { previewWeek } from "../src/autopilot/week.js";
import { runMigrations } from "../src/db/migrate.js";
import {
  autopilotStart,
  autopilotDecision,
  channel,
  channelPosting,
  autopilotChannel,
  autopilotMark,
  settings,
  video,
  account,
  post,
} from "../src/db/schema.js";
import { hoursBetween } from "../src/domain/posting.js";
import { dayIn } from "../src/domain/autopilot.js";
import { buildServer, VideoService } from "../src/index.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { PipelineService } from "../src/pipeline/service.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

// FR-AP-2, FR-AP-3, FR-AP-4, FR-AP-6. Real transactions and queue, no worker.
let fresh: Awaited<ReturnType<typeof freshDatabase>>;
const db = () => fresh.database.db;
let queue: JobQueue;
let videos: VideoService;
let now: number;
let used: number;
const messages: string[] = [];
const problems: string[] = [];
const hours = [{ days: [1, 2, 3, 4, 5, 6, 7], time: "12:00" }];
const ideas =
  "amber cactus dolphin ember forest gravel honey island kettle lemon magnet needle ocean planet quartz river sandal tiger walnut zebra".split(
    " ",
  );
const changes = { ideas, never: [], byHand: true, variety: false };
function budget(): Budget {
  const r = {
    at: now,
    fiveHours: { used, reset: now + 3600000 },
    week: { used: 0, reset: null },
  };
  return {
    costs: INITIAL_COSTS,
    limits: {
      checkedAt: now,
      "claude-cli": r,
      "codex-cli": structuredClone(r),
    },
    weekShare: 70,
    pausedUntil: null,
  };
}
function planner(make: Pick<VideoService, "makeByItself"> = videos) {
  return new Planner({
    db: db(),
    clock: () => now,
    budget: async () => budget(),
    videos: make,
    tell: async (text) => {
      messages.push(text);
      return true;
    },
    problem: (_, e, what) => problems.push(what + " " + (e as Error).message),
  });
}
beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url);
  const jobs = new JobService(db(), queue);
  await jobs.start();
  videos = new VideoService(db(), new PipelineService(db(), jobs));
}, 60000);
afterAll(async () => {
  await queue?.stop();
  await fresh?.drop();
});
beforeEach(async () => {
  await db().delete(video);
  await db().delete(channel);
  await db().delete(autopilotStart);
  await db().delete(settings);
  await db().insert(settings).values({ id: 1 });
  messages.length = 0;
  problems.length = 0;
  now = Date.parse("2027-03-08T21:00:00Z");
  used = 0;
});
async function add(
  slug: string,
  timeZone = "UTC",
  over: AutopilotChanges = {},
) {
  const [row] = await db()
    .insert(channel)
    .values({ ...channelInput(slug), name: slug })
    .returning();
  const channelId = row!.id;
  await db().insert(channelPosting).values({ channelId, hours, timeZone });
  await db()
    .insert(autopilotChannel)
    .values({ channelId, on: true, changes: { ...changes, ...over } });
  await db()
    .insert(autopilotMark)
    .values(
      ideas.map((text) => ({
        channelId,
        text,
        mark: {
          subject: text,
          area: "",
          sensitive: "none" as const,
          asked: [],
          never: [],
          reason: "",
        },
      })),
    );
  return channelId;
}
const starts = () => db().select().from(autopilotStart);
const lines = () => db().select().from(autopilotDecision);
test("restart in a start, concurrent passes, a deleted film and a missed hour", async () => {
  const id = await add("first");
  // Nothing of a start that broke stays, and the pass goes on.
  await planner({
    async makeByItself(may, input) {
      await videos.makeByItself(may, input);
      throw new Error("restart");
    },
  }).run();
  expect(problems).toEqual(["start restart"]);
  expect(await db().$count(video)).toBe(0);
  await Promise.all([planner().run(), planner().run()]);
  const [v] = await starts();
  expect(v?.channelId).toBe(id);
  expect(await starts()).toHaveLength(1);
  await videos.remove(v!.videoId!);
  await planner().run();
  expect(await starts()).toHaveLength(1);
  now += 2 * DAY;
  await Promise.all([planner().run(), planner().run()]);
  expect((await lines()).filter((d) => d.kind === "hour_empty")).toHaveLength(
    1,
  );
  expect(messages).toHaveLength(1);
});
test("Ask me, the draft while off, and a real choice while on", async () => {
  const id = await add("ask");
  await db().update(autopilotChannel).set({ on: false, mode: "ask" });
  const app = buildServer({ db: db(), planner: planner() });
  try {
    const url = "/api/channels/" + id + "/autopilot/";
    const result = await app.inject({
      method: "POST",
      url: url + "week",
      payload: {
        change: { settings: { ideas: ["An unsaved idea"] } },
        posting: {
          hours,
          timeZone: "UTC",
          before: "yes",
          noticeHours: 4,
          lateHours: 3,
        },
      },
    });
    expect(result.statusCode).toBe(200);
    expect(result.json().hours[0].topic).toBe("An unsaved idea");
    expect(await lines()).toHaveLength(0);
    expect(await starts()).toHaveLength(0);
    expect((await db().select().from(autopilotChannel))[0]?.on).toBe(false);
    await db().update(autopilotChannel).set({ on: true });
    now -= 8 * 3600000;
    const offer = await previewWeek(db(), id, {}, now);
    const slot = offer.hours[0]!;
    expect(slot.options).toHaveLength(3);
    expect(slot.ask).toBe(true);
    await planner().run();
    expect(await starts()).toHaveLength(0);
    const pick = {
      hour: slot.hour,
      title: slot.options[1]!.title,
      topicId: null,
    };
    const choose = () =>
      app.inject({ method: "POST", url: url + "pick", payload: pick });
    expect((await choose()).statusCode).toBe(200);
    expect((await choose()).statusCode).toBe(409);
    expect((await db().select().from(video))[0]?.title).toBe(pick.title);
  } finally {
    await app.close();
  }
});
test("one reading fits just one film across channels; no account or an owner post keeps an hour", async () => {
  const id = await add("account", "UTC", { byHand: false });
  await planner().run();
  expect(await starts()).toHaveLength(0);
  await db()
    .insert(account)
    .values({
      channelId: id,
      platform: "instagram",
      externalId: "local",
      name: "test",
      sealed: "fixture",
      connectedAt: new Date(now),
      checkedAt: new Date(now),
    });
  const [manual] = await db()
    .insert(video)
    .values({
      channelId: id,
      title: "By hand",
      topic: { type: "text", text: "A new film" },
    })
    .returning();
  await db()
    .insert(post)
    .values({
      channelId: id,
      videoId: manual!.id,
      platform: "instagram",
      plannedAt: new Date("2027-03-09T12:00Z"),
      state: "planned",
    });
  await planner().run();
  expect(await starts()).toHaveLength(0);
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    await new CalendarService(db()).plan(manual!.id, {
      platforms: ["instagram"],
      plannedAt: null,
    });
  } finally {
    clock.mockRestore();
  }
  await videos.remove(manual!.id);
  await planner().run();
  expect(await starts()).toHaveLength(0);
  expect((await lines()).find((d) => d.kind === "hour_empty")?.details).toEqual(
    { why: "owner" },
  );
  await add("second");
  await add("third");
  used = 70;
  await Promise.all([planner().run(), planner().run()]);
  expect(await starts()).toHaveLength(1);
  now += DAY;
  used = 0;
  await planner().run();
  expect((await starts()).some((v) => v.channelId === id)).toBe(true);
});
test("same facts, same turns. Reserve, early notice and a late wake", async () => {
  const id = await add("night", "UTC", { before: "stop", gentle: 0 });
  await add("other");
  now = Date.parse("2027-03-08T12:30Z");
  const { facts } = await factsOf(db(), id, now);
  facts.hours = [Date.parse("2027-03-09T09:00Z")];
  const cap = await capacity(db(), budget(), now);
  const other = { ...facts, id: "other" };
  expect(plan([facts, other], cap)).toEqual(plan([other, facts], cap));
  const first = plan([facts], cap).slots[0]!;
  expect(new Date(first.makeAt).toISOString()).toBe("2027-03-08T18:30:00.000Z");
  expect(first.ready).toBe(false);
  facts.settings.reserve = 1;
  expect(plan([facts], cap).turns).toHaveLength(1);
  now = facts.hours[0]! - 3600000;
  expect(
    plan([facts], await capacity(db(), budget(), now)).slots[0]?.reason,
  ).toBe("too_late");
});

const seed = 400395;
test(
  "weeks across both clock changes, seed " + seed,
  async () => {
    let random = seed;
    const next = () => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      return random;
    };
    const paris = await add("paris", "Europe/Paris");
    const york = await add("york", "America/New_York");
    const third = await add("third");
    const zones = new Map([
      [paris, "Europe/Paris"],
      [york, "America/New_York"],
      [third, "UTC"],
    ]);
    const first = Date.parse("2027-03-12T01:00Z");
    const dates = [
      ...Array.from({ length: 10 }, (_, i) => first + i * 2 * DAY),
      ...Array.from(
        { length: 6 },
        (_, i) => Date.parse("2027-10-29T01:00Z") + i * 2 * DAY,
      ),
    ];
    const expected = new Map<string, number>();
    const seen = new Set<number>();
    for (const [i, t] of dates.entries()) {
      now = t + (next() % 1800000);
      const stop = i === 3;
      const held = i === 5;
      const paused = i === 6;
      const off = i === 7;
      used = i === 8 ? 100 : 0;
      await db()
        .update(settings)
        .set({ stoppedAt: stop ? new Date(now) : null, postingStopped: stop });
      await db()
        .update(channelPosting)
        .set({ stoppedAt: held ? new Date(now) : null, paused: held })
        .where(eq(channelPosting.channelId, paris));
      await db()
        .update(autopilotChannel)
        .set({ on: !off, pausedAt: paused ? new Date(now) : null })
        .where(eq(autopilotChannel.channelId, york));
      if (i === 9) {
        const [made] = await starts();
        await videos.remove(made!.videoId!);
      }
      if (i === 10) {
        await db().delete(video).where(eq(video.channelId, third));
        await db().delete(channel).where(eq(channel.id, third));
        zones.delete(third);
      }
      if (i === 12)
        await db()
          .update(channelPosting)
          .set({ hours: [{ ...hours[0]!, time: "14:00" }] })
          .where(eq(channelPosting.channelId, paris));
      if (i !== 4) {
        if (i === 2 || i === 15)
          await Promise.all([planner().run(), planner().run()]);
        else await planner().run();
      }
      const all = await starts();
      const reasons = (await lines()).filter(
        (d) => d.kind === "hour_empty" || d.kind === "hour_filled",
      );
      const keys = reasons.map((d) => d.channelId + "/" + Number(d.hour));
      expect(new Set(keys).size).toBe(keys.length);
      const counts = new Map<string, number>();
      const count = (key: string, max: number) => {
        const n = 1 + (counts.get(key) ?? 0);
        counts.set(key, n);
        expect(n, key).toBeLessThanOrEqual(max);
      };
      for (const v of all) {
        count(dayIn("Europe/Paris", v.startedAt), 2);
        if (!v.channelId) continue;
        const zone = zones.get(v.channelId)!;
        count(v.channelId + "/start/" + week(zone, +v.startedAt), 4);
        count(v.channelId + "/post/" + week(zone, +v.hour!), 4);
        const key = v.channelId + "/" + Number(v.hour);
        count(key, 1);
        expect(keys).toContain(key);
        if (seen.has(v.id)) continue;
        seen.add(v.id);
        expect(
          stop ||
            used === 100 ||
            (held && v.channelId === paris) ||
            ((off || paused) && v.channelId === york),
        ).toBe(false);
        expect(+v.hour!).toBeGreaterThan(now);
        expected.set(v.channelId, 1 + (expected.get(v.channelId) ?? 0));
      }
      if (i === 4) continue;
      for (const [id, timeZone] of zones) {
        if (id === york && off) continue;
        const from = i === 0 ? now : dates[i - 1]! + 1800000;
        const schedule =
          id === paris && i >= 12 ? [{ ...hours[0]!, time: "14:00" }] : hours;
        for (const at of hoursBetween({ timeZone, hours: schedule }, from, now))
          expect(keys, id + " " + new Date(at).toISOString()).toContain(
            id + "/" + at,
          );
      }
    }
    for (const id of [paris, york, third])
      expect(expected.get(id)).toBeGreaterThan(0);
  },
  60000,
);

test("a Stop, a change of hour or an owner edit during the budget read wins", async () => {
  const id = await add("changed");
  const pass = (change: () => Promise<unknown>) =>
    new Planner({
      db: db(),
      clock: () => now,
      videos,
      budget: async () => {
        await change();
        return budget();
      },
    }).run();
  await pass(async () =>
    db()
      .update(settings)
      .set({ stoppedAt: new Date(now), postingStopped: true }),
  );
  await db().update(settings).set({ stoppedAt: null, postingStopped: false });
  await pass(async () => db().update(autopilotChannel).set({ mode: "ask" }));
  await db().update(autopilotChannel).set({ mode: "show" });
  await pass(async () => db().update(channelPosting).set({ hours: [] }));
  expect(await starts()).toHaveLength(0);
  expect((await previewWeek(db(), id, {}, now)).hours).toEqual([]);
});

test("unknown readings, the weekly share, a sensitive topic and a missed film", async () => {
  const id = await add("caution", "UTC", {
    sensitive: "ask",
    before: "nothing",
    gentle: 0,
    ideas: ["Owls at dusk"],
  });
  const slot = (await previewWeek(db(), id, {}, now)).hours[0]!;
  expect(slot).toMatchObject({ yes: true, ask: true, reason: "no_answer" });
  await planner().pick(id, {
    hour: slot.hour,
    topicId: null,
    title: slot.topic!,
  });
  expect((await starts())[0]?.sensitive).toBe(true);
  now = Date.parse(slot.hour);
  await Promise.all([planner().run(), planner().run()]);
  expect((await lines()).filter((d) => d.kind === "hour_missed")).toHaveLength(
    1,
  );
  expect(messages).toHaveLength(1);
  const { facts } = await factsOf(db(), id, now, {
    change: { settings: changes },
  });
  const data = budget();
  const cap = await capacity(db(), data, now);
  for (const agent of facts.order)
    data.limits![agent]!.week = { used: 69, reset: now + DAY };
  expect(plan([facts], cap).slots[0]?.reason).toBe("week_share");
  cap.budget.limits = null;
  expect(plan([facts], cap).slots[0]?.reason).toBe("limits_unknown");
});
