import { eq } from "drizzle-orm";
import { expect, test, vi } from "vitest";
import { AiLimitService } from "../src/ai-limits/service.js";
import { DAY } from "../src/autopilot/plan.js";
import { beginPlanning, faultName } from "../src/autopilot/planner.js";
import { AutopilotService } from "../src/autopilot/service.js";
import { previewWeek } from "../src/autopilot/week.js";
import { ChannelService } from "../src/channels/service.js";
import {
  autopilot,
  autopilotChannel,
  autopilotDecision,
  autopilotStart,
  channelPosting,
  video,
} from "../src/db/schema.js";
import { PostingService } from "../src/posting/service.js";
import { hours, ideas, plannerWorld } from "./helpers/planner-world.js";

// The planner's faults as a dense simulation found them (FR-AP-6, ADR-M28).
const world = plannerWorld();
const { db, planner, add, lines, starts, empty, messages, problems } = {
  ...world,
};
const HOUR = 3600000;
const at = (iso: string) => (world.now = Date.parse(iso + "Z"));
const rows = () => db().select().from(autopilotChannel);
const setHours = (id: string, time: string, timeZone = "UTC") =>
  world.owner(() =>
    new PostingService(db()).change(id, {
      hours: [{ ...hours[0]!, time }],
      timeZone,
      before: "yes",
      noticeHours: 4,
      lateHours: 3,
    }),
  );

test("a pass never fails: a lasting fault is told once, and the next pass goes on", async () => {
  await add("fault");
  let broken = true;
  const p = planner({
    budget: async () => {
      if (broken) throw new Error("no reading");
      return world.budget();
    },
  });
  for (let i = 0; i < 3; i++) await p.run();
  expect(problems).toEqual(["limits no reading"]);
  expect((await rows())[0]!.pending).toEqual({
    [Date.parse("2027-03-09T12:00Z")]: "limits_unknown",
  });
  broken = false;
  await p.run();
  expect(await starts()).toHaveLength(1);
  broken = true;
  world.now += DAY;
  await p.run();
  expect(problems).toHaveLength(2);

  const gone = new Proxy(db(), {
    get: () => () => {
      throw new Error("no database");
    },
  });
  await expect(planner({ db: gone }).run()).resolves.toBeUndefined();
});

test("one channel that cannot be read does not hold up the others", async () => {
  await add("good");
  const bad = await add("bad");
  await db()
    .update(channelPosting)
    .set({ timeZone: "Nowhere/None" })
    .where(eq(channelPosting.channelId, bad));
  const p = planner();
  await p.run();
  await p.run();
  expect(await starts()).toHaveLength(1);
  expect(problems).toHaveLength(1);
});

test("planning begins without anyone waiting for it, and is scheduled in the end", async () => {
  const run = vi.fn(async () => undefined);
  const schedule = vi
    .fn(async () => undefined)
    .mockRejectedValueOnce(new Error("queue"))
    .mockRejectedValueOnce(new Error("queue"));
  const problem = vi.fn();
  await beginPlanning({ run }, schedule, problem, 1);
  expect(schedule).toHaveBeenCalledTimes(3);
  expect(problem).toHaveBeenCalledTimes(1);
  // A database error quotes the query and its values: the log gets its code.
  const cause = Object.assign(new Error("secret"), { code: "57P01" });
  expect(faultName(new Error("Failed query: secret", { cause }))).toBe(
    "Error 57P01",
  );
  expect(faultName("secret")).toBe("unknown");
});

test("after five days asleep one message about all channels, and each hour in the log", async () => {
  world.used = 100;
  await add("alpha", "Europe/Paris");
  await add("beta", "Europe/Paris", { byHand: false });
  await planner().run();
  // At night there: it waits for the morning.
  at("2027-03-13T21:30");
  await planner().run();
  expect(messages).toEqual([]);
  expect(await empty()).toHaveLength(10);
  at("2027-03-14T06:30");
  await planner().run();
  await planner().run();
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatch(/^The Autopilot left \d+ posting hours/);
  expect(messages[0]).toContain("alpha: 5 hours, ");
  expect(messages[0]).toContain("beta: ");
  expect(messages[0]).toContain("The AI limits leave no room");
});

test("a message that is not taken is sent again; two passes send one", async () => {
  await add("told", "UTC", { byHand: false });
  await planner().run();
  at("2027-03-09T13:00");
  let sent = 0;
  // A crash after sending and before it is marked: twice, never not at all.
  await planner({
    tell: async () => {
      sent++;
      throw new Error("crash");
    },
  }).run();
  await planner({ tell: async () => false }).run();
  expect(sent).toBe(1);
  await Promise.all([planner().run(), planner().run()]);
  await planner().run();
  expect(messages).toHaveLength(1);
  expect(messages[0]).toContain("told: Tue");
  expect(messages[0]).toContain("No account is connected");
  expect((await rows())[0]!.notices).toEqual([]);
});

test("an hour missed under the old hours keeps its decision when the owner changes them", async () => {
  const id = await add("change", "UTC", { byHand: false });
  at("2027-03-09T11:59");
  await planner().run();
  at("2027-03-09T12:01");
  await setHours(id, "15:00");
  expect(await empty()).toEqual([["2027-03-09T12:00", "account"]]);
  await planner().run();
  // The new hour is under the new rules; so is another time zone.
  at("2027-03-09T15:01");
  await setHours(id, "15:00", "America/New_York");
  expect(await empty()).toEqual([
    ["2027-03-09T12:00", "account"],
    ["2027-03-09T15:00", "account"],
  ]);
  await planner().run();
  at("2027-03-09T20:01");
  await world.owner(() => new AutopilotService(db()).change(id, { on: false }));
  expect((await empty()).at(-1)).toEqual(["2027-03-09T20:00", "account"]);
});

test("an archived channel misses nothing, and keeps what it missed before", async () => {
  const id = await add("shelf", "UTC", { byHand: false });
  at("2027-03-09T11:59");
  await planner().run();
  at("2027-03-09T12:01");
  const channels = new ChannelService(db(), {}, () => new Date(world.now));
  await channels.setArchived(id, true);
  world.now += 5 * DAY;
  await planner().run();
  await channels.setArchived(id, false);
  await planner().run();
  expect(await empty()).toEqual([["2027-03-09T12:00", "account"]]);
});

test("the reason is the one that was true: no guess of the first look stays", async () => {
  const id = await add("week", "UTC", { maxPerWeek: 1 });
  at("2027-03-14T21:00");
  await db()
    .insert(autopilotStart)
    .values({
      channelId: id,
      startedAt: new Date(world.now - DAY),
      hour: new Date(world.now - 9 * HOUR),
    });
  const budget = vi.fn(async () => world.budget());
  await planner({ budget }).run();
  // The week says no already, so nobody reads the limits for it.
  expect(budget).not.toHaveBeenCalled();
  world.now += 16 * HOUR;
  await planner().run();
  expect(await empty()).toEqual([["2027-03-15T12:00", "weekly_maximum"]]);
});

test("the last look before it was too late counts, not the ones after", async () => {
  await add("full", "UTC");
  world.used = 100;
  await planner().run();
  world.used = 0;
  at("2027-03-09T10:00");
  await planner().run();
  at("2027-03-09T12:00");
  await planner().run();
  // Then it is away each time an evening comes.
  at("2027-03-10T19:00");
  await planner().run();
  at("2027-03-12T10:00");
  await planner().run();
  expect(await empty()).toEqual([
    ["2027-03-09T12:00", "limits"],
    ["2027-03-10T12:00", "too_late"],
    ["2027-03-11T12:00", "too_late"],
  ]);
});

test("the preview says what the planner will: one place left for two channels", async () => {
  const ids = [await add("alpha"), await add("beta")].sort();
  await db().insert(autopilot).values({ id: 1, dailyMax: 1 });
  const read = vi
    .spyOn(AiLimitService.prototype, "budget")
    .mockImplementation(async () => world.budget());
  try {
    const before = await rows();
    const views = [];
    for (const id of ids)
      views.push(await previewWeek(db(), id, {}, world.now));
    expect(views.map((v) => v.hours[0]!.reason)).toEqual([
      null,
      "daily_maximum",
    ]);
    // Its draft counts, not what is saved: "Ask me" leaves the place to the other.
    await db()
      .update(autopilotChannel)
      .set({ mode: "ask" })
      .where(eq(autopilotChannel.channelId, ids[0]!));
    expect(
      (await previewWeek(db(), ids[1]!, {}, world.now)).hours[0]!.reason,
    ).toBeNull();
    const back = { change: { mode: "show" as const } };
    const draft = await previewWeek(db(), ids[0]!, back, world.now);
    expect(draft.hours[0]!.reason).toBeNull();
    await db().update(autopilotChannel).set({ mode: "show" });
    expect((await rows()).map((r) => r.pending)).toEqual(
      before.map((r) => r.pending),
    );
    expect([await lines(), await starts()]).toEqual([[], []]);
    await planner().run();
    expect((await starts()).map((s) => s.channelId)).toEqual([ids[0]]);
    const other = (await rows()).find((r) => r.channelId === ids[1])!;
    expect(Object.values(other.pending)).toEqual(["daily_maximum"]);
  } finally {
    read.mockRestore();
  }
});

test("what the preview offers can be picked, also when another channel has the day's last place", async () => {
  // Alpha, waiting longest, takes it; beta's answered hour of today is lost with it.
  at("2027-03-09T06:00");
  await add("alpha");
  const beta = await add("beta");
  await db().insert(autopilot).values({ id: 1, dailyMax: 1 });
  await db()
    .insert(autopilotStart)
    .values({
      channelId: beta,
      startedAt: new Date(world.now - 9 * DAY),
      hour: new Date(world.now - 9 * DAY),
    });
  await db()
    .update(autopilotChannel)
    .set({ mode: "ask" })
    .where(eq(autopilotChannel.channelId, beta));
  await db()
    .insert(autopilotDecision)
    .values({
      channelId: beta,
      hour: new Date("2027-03-09T12:00Z"),
      kind: "topic_chosen",
      details: { title: ideas[0]! },
    });
  const read = vi
    .spyOn(AiLimitService.prototype, "budget")
    .mockImplementation(async () => world.budget());
  try {
    const view = await previewWeek(db(), beta, {}, world.now);
    expect(view.hours[0]!.reason).toBe("daily_maximum");
    const offer = view.hours[1]!;
    await planner().pick(beta, {
      ...{ hour: offer.hour, decision: offer.decision },
      topicId: null,
      title: offer.options[0]!.title,
    });
    expect((await lines()).map((d) => d.kind)).toContain("topic_chosen");
  } finally {
    read.mockRestore();
  }
});

test("an hour that cannot be used takes no place, no topic and no reserve", async () => {
  at("2027-03-08T11:00");
  const id = await add("late", "UTC", { maxPerWeek: 1, reserve: 1 });
  const view = await previewWeek(db(), id, {}, world.now);
  expect(view.hours.slice(0, 3).map((h) => [h.reason, h.topic])).toEqual([
    ["too_late", null],
    ["limits_unknown", ideas[0]],
    ["weekly_maximum", null],
  ]);
  await planner().run();
  const [start] = await starts();
  expect(start!.hour!.toISOString()).toBe("2027-03-09T12:00:00.000Z");
});

test("an hour this week that no start can reach any more leaves the topic to the next", async () => {
  // Sunday: the week's one start is used up, and a second hour of it is ahead.
  at("2027-03-13T21:00");
  const id = await add("spent", "UTC", { maxPerWeek: 1 });
  await db()
    .insert(autopilotStart)
    .values({
      channelId: id,
      startedAt: new Date(world.now - DAY),
      hour: new Date(Date.parse("2027-03-22T12:00Z")),
    });
  const { hours: view } = await previewWeek(db(), id, {}, world.now);
  expect(view.slice(0, 2).map((h) => [h.reason, h.topic])).toEqual([
    ["weekly_maximum", ideas[0]],
    ["limits_unknown", ideas[0]],
  ]);
});

test("a pass with nothing to do reads little, whatever the history", async () => {
  at("2027-03-08T14:00");
  const old = async (slug: string) => {
    const channelId = await add(slug, "UTC", { ideas: ideas.slice(0, 3) });
    const made = await db()
      .insert(video)
      .values(
        Array.from({ length: 208 }, (_, i) => ({
          channelId,
          title: "History " + i,
          topic: { type: "text" as const, text: "Old subject " + i },
          createdAt: new Date(world.now - (i + 1) * 1.75 * DAY),
        })),
      )
      .returning();
    await db()
      .insert(autopilotStart)
      .values(
        made.map((v) => ({
          channelId,
          videoId: v.id,
          hour: v.createdAt,
          startedAt: v.createdAt,
          ended: "done" as const,
        })),
      );
  };
  const client = await world.pool().connect();
  const proto = Object.getPrototypeOf(client) as typeof client;
  client.release();
  const measure = async () => {
    const p = planner();
    await p.run(); // the first look writes down that it looked
    const query = vi.spyOn(proto, "query");
    try {
      const times = [];
      const counts = [];
      for (let i = 0; i < 9; i++) {
        world.now += 60000;
        query.mockClear();
        const from = performance.now();
        await p.run();
        times.push(performance.now() - from);
        counts.push(query.mock.calls.length);
      }
      // The middle one of nine: the job queue of this process asks the
      // database too, now and then, and its questions are counted with these.
      const middle = (all: number[]) => all.sort((a, b) => a - b)[4]!;
      return { queries: middle(counts), ms: middle(times) };
    } finally {
      query.mockRestore();
    }
  };
  await old("one");
  const one = await measure();
  expect(one.queries).toBeLessThanOrEqual(10);
  // 24 hours a day, and three more channels: not one query more.
  await db()
    .update(channelPosting)
    .set({
      hours: Array.from({ length: 24 }, (_, i) => ({
        ...hours[0]!,
        time: String(i).padStart(2, "0") + ":30",
      })),
    });
  await db()
    .update(autopilotChannel)
    .set({ pausedAt: new Date(world.now) });
  const dense = await measure();
  await old("two");
  await old("three");
  await old("four");
  const four = await measure();
  if (process.env.SHOW_SPEED)
    process.stdout.write(JSON.stringify({ one, dense, four }) + "\n");
  expect(dense.queries).toBeLessThanOrEqual(10);
  expect(four.queries).toBe(dense.queries);
  // 20 ms is the aim; a busy CI machine gets room, a second does not pass.
  expect(four.ms / 4).toBeLessThan(200);
  expect(await starts()).toHaveLength(4 * 208);
}, 60000);
