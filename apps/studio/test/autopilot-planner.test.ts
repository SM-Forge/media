import {
  DEFAULT_POSTING,
  WeekPreview,
  type GenerationTime,
} from "@media/schema";
import { CalendarService } from "../src/calendar/service.js";
import { test, expect, vi } from "vitest";
import { plan, DAY } from "../src/autopilot/plan.js";
import { factsOf, capacity } from "../src/autopilot/plan-facts.js";
import { previewWeek } from "../src/autopilot/week.js";
import {
  channelPosting,
  autopilotChannel,
  settings,
  video,
  account,
  post,
} from "../src/db/schema.js";
import { buildServer } from "../src/index.js";
import { changes, hours, plannerWorld } from "./helpers/planner-world.js";

// FR-AP-2, FR-AP-3, FR-AP-4, FR-AP-6. The weeks are in `autopilot-planner-weeks.test.ts`.
const world = plannerWorld();
const { db, planner, add, starts, lines, budget, messages, problems } = {
  ...world,
};
test("restart in a start, concurrent passes, a deleted film and a missed hour", async () => {
  const id = await add("first");
  // Nothing of a start that broke stays, and the pass goes on.
  await planner({
    videos: {
      async makeByItself(may, input) {
        await world.videos.makeByItself(may, input);
        throw new Error("restart");
      },
    },
  }).run();
  expect(problems).toEqual(["start restart"]);
  expect(await db().$count(video)).toBe(0);
  await Promise.all([planner().run(), planner().run()]);
  const [v] = await starts();
  expect(v?.channelId).toBe(id);
  expect(await starts()).toHaveLength(1);
  await world.videos.remove(v!.videoId!);
  await planner().run();
  expect(await starts()).toHaveLength(1);
  world.now += 2 * DAY;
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
    // This route has the real clock: from 09:00 UTC, noon today is too late.
    const next = (result.json() as WeekPreview).hours.find(
      (h) => h.empty !== "too_late",
    );
    expect(next?.topic).toBe("An unsaved idea");
    expect(await lines()).toHaveLength(0);
    expect(await starts()).toHaveLength(0);
    expect((await db().select().from(autopilotChannel))[0]?.on).toBe(false);
    await db().update(autopilotChannel).set({ on: true });
    world.now -= 8 * 3600000;
    const offer = await previewWeek(db(), id, {}, world.now);
    const slot = offer.hours[0]!;
    expect(slot.options).toHaveLength(3);
    expect(slot.ask).toBe(true);
    await planner().run();
    expect(await starts()).toHaveLength(0);
    const pick = {
      ...{ hour: slot.hour, decision: slot.decision },
      title: slot.options[1]!.title,
      topicId: null,
    };
    const choose = (payload: object = pick) =>
      app.inject({ method: "POST", url: url + "pick", payload });
    // A page from before the update does not say what it saw.
    const old = await choose({ ...pick, decision: undefined });
    expect(old.statusCode).toBe(409);
    expect(old.body).toContain("Load the page again");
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
      connectedAt: new Date(world.now),
      checkedAt: new Date(world.now),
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
  const clock = vi.spyOn(Date, "now").mockReturnValue(world.now);
  try {
    await new CalendarService(db()).plan(manual!.id, {
      platforms: ["instagram"],
      plannedAt: null,
    });
  } finally {
    clock.mockRestore();
  }
  await world.videos.remove(manual!.id);
  await planner().run();
  expect(await starts()).toHaveLength(0);
  expect((await lines()).find((d) => d.kind === "hour_empty")?.details).toEqual(
    { why: "owner" },
  );
  await add("second");
  await add("third");
  world.used = 70;
  await Promise.all([planner().run(), planner().run()]);
  expect(await starts()).toHaveLength(1);
  world.now += DAY;
  world.used = 0;
  await planner().run();
  expect((await starts()).some((v) => v.channelId === id)).toBe(true);
});
test("same facts, same turns. Reserve, early notice and a late wake", async () => {
  const id = await add("night", "UTC", { before: "stop", gentle: 0 });
  await add("other");
  world.now = Date.parse("2027-03-08T12:30Z");
  const { facts } = await factsOf(db(), id, world.now);
  facts.hours = [Date.parse("2027-03-09T09:00Z")];
  const cap = await capacity(db(), budget(), world.now);
  const other = { ...facts, id: "other" };
  expect(plan([facts, other], cap)).toEqual(plan([other, facts], cap));
  const first = plan([facts], cap).slots[0]!;
  expect(new Date(first.makeAt).toISOString()).toBe("2027-03-08T18:30:00.000Z");
  expect(first.ready).toBe(false);
  facts.settings.reserve = 1;
  expect(plan([facts], cap).turns).toHaveLength(1);
  world.now = facts.hours[0]! - 3600000;
  expect(
    plan([facts], await capacity(db(), budget(), world.now)).slots[0]?.reason,
  ).toBe("too_late");
});

test.each<{
  make: GenerationTime;
  now: string;
  hour: string;
  expected: string;
}>([
  {
    make: "night",
    now: "2027-03-27T17:00Z",
    hour: "2027-03-28T16:00Z",
    expected: "2027-03-27T19:00Z",
  },
  {
    make: "day",
    now: "2027-03-27T17:00Z",
    hour: "2027-03-28T16:00Z",
    expected: "2027-03-28T05:00Z",
  },
  {
    make: "now",
    now: "2027-03-27T17:00Z",
    hour: "2027-03-28T16:00Z",
    expected: "2027-03-27T17:00Z",
  },
  {
    make: { daysBefore: 2, time: "17:45" },
    now: "2027-03-26T14:00Z",
    hour: "2027-03-28T16:00Z",
    expected: "2027-03-26T16:45Z",
  },
  {
    make: { daysBefore: 0, time: "02:30" },
    now: "2027-03-27T17:00Z",
    hour: "2027-03-28T16:00Z",
    expected: "2027-03-28T01:30Z",
  },
  {
    make: { daysBefore: 0, time: "02:30" },
    now: "2027-10-30T17:00Z",
    hour: "2027-10-31T17:00Z",
    expected: "2027-10-31T00:30Z",
  },
])(
  "FR-AP-6: $make on the Paris clock for $hour",
  async ({ make, now, hour, expected }) => {
    world.now = Date.parse(now);
    const id = await add("paris", "Europe/Paris", { make });
    const { facts } = await factsOf(db(), id, world.now);
    facts.hours = [Date.parse(hour)];
    const cap = await capacity(db(), budget(), world.now);
    expect(plan([facts], cap).slots[0]).toMatchObject({
      makeAt: Date.parse(expected),
      requestedMakeAt: make === "now" ? null : Date.parse(expected),
      earlyStarts: [],
    });
  },
);

test("FR-AP-5 and FR-AP-6: the draft reports early starts for notice, deadline and reserve", async () => {
  world.now = Date.parse("2027-03-08T12:30Z");
  const id = await add("conflict", "UTC", { gentle: 0 });
  await world.connect(id);
  const make = { daysBefore: 0, time: "09:30" };
  const preview = async (before: "yes" | "stop", reserve = 0) => {
    const week = WeekPreview.parse(
      await previewWeek(
        db(),
        id,
        {
          change: { settings: { make, before, reserve } },
          posting: {
            timeZone: DEFAULT_POSTING.timeZone,
            before: DEFAULT_POSTING.before,
            noticeHours: 4,
            lateHours: 3,
            hours: [{ time: "12:00", days: [2] }],
          },
        },
        world.now,
      ),
    );
    return week.hours[0];
  };
  expect(await preview("yes")).toMatchObject({
    hour: "2027-03-09T12:00:00.000Z",
    requestedMakeAt: "2027-03-09T09:30:00.000Z",
    makeAt: "2027-03-09T09:00:00.000Z",
    yes: true,
    earlyStarts: ["production_deadline"],
  });
  expect(await preview("stop")).toMatchObject({
    makeAt: "2027-03-09T05:00:00.000Z",
    tellAt: "2027-03-09T08:00:00.000Z",
    yes: false,
    earlyStarts: ["owner_notice"],
  });
  expect(await preview("stop", 1)).toMatchObject({
    makeAt: "2027-03-08T12:30:00.000Z",
    earlyStarts: ["owner_notice", "reserve"],
  });
  expect(await starts()).toHaveLength(0);
});

test("FR-AP-6: the live planner finds a slot six local days ahead and waits for the selected minute", async () => {
  const id = await add("ahead", "Europe/Paris", {
    make: { daysBefore: 6, time: "18:45" },
  });
  await db()
    .update(channelPosting)
    .set({ hours: [{ days: [7], time: "21:00" }] });
  world.now = Date.parse("2027-03-22T17:44Z");
  await planner().run();
  expect(await starts()).toHaveLength(0);
  world.now += 60_000;
  await planner().run();
  expect(await starts()).toMatchObject([
    { channelId: id, hour: new Date("2027-03-28T19:00Z") },
  ]);
});

test("a Stop, a change of hour or an owner edit during the budget read wins", async () => {
  const id = await add("changed");
  const pass = (change: () => Promise<unknown>) =>
    planner({
      budget: async () => {
        await change();
        return budget();
      },
    }).run();
  await pass(async () =>
    db()
      .update(settings)
      .set({ stoppedAt: new Date(world.now), postingStopped: true }),
  );
  await db().update(settings).set({ stoppedAt: null, postingStopped: false });
  await pass(async () => db().update(autopilotChannel).set({ mode: "ask" }));
  await db().update(autopilotChannel).set({ mode: "show" });
  await pass(async () => db().update(channelPosting).set({ hours: [] }));
  expect(await starts()).toHaveLength(0);
  expect((await previewWeek(db(), id, {}, world.now)).hours).toEqual([]);
});

test("unknown readings, the weekly share, a sensitive topic and a missed film", async () => {
  const id = await add("caution", "UTC", {
    sensitive: "ask",
    before: "nothing",
    gentle: 0,
    ideas: ["Owls at dusk"],
  });
  const slot = (await previewWeek(db(), id, {}, world.now)).hours[0]!;
  expect(slot).toMatchObject({ yes: true, ask: true, reason: "no_answer" });
  await planner().pick(id, {
    ...{ hour: slot.hour, decision: slot.decision },
    topicId: null,
    title: slot.topic!,
  });
  expect((await starts())[0]?.sensitive).toBe(true);
  world.now = Date.parse(slot.hour);
  await Promise.all([planner().run(), planner().run()]);
  expect((await lines()).filter((d) => d.kind === "hour_missed")).toHaveLength(
    1,
  );
  expect(messages).toHaveLength(1);
  const { facts } = await factsOf(db(), id, world.now, {
    change: { settings: changes },
  });
  const data = budget();
  const cap = await capacity(db(), data, world.now);
  for (const agent of facts.order)
    data.limits![agent]!.week = { used: 69, reset: world.now + DAY };
  expect(plan([facts], cap).slots[0]?.reason).toBe("week_share");
  cap.budget.limits = null;
  expect(plan([facts], cap).slots[0]?.reason).toBe("limits_unknown");
});

test("an expired topic is taken only at the hour it was selected for (V15-05)", async () => {
  const id = await add("held", "UTC", { gentle: 0 });
  const { facts } = await factsOf(db(), id, world.now);
  const hour = Date.parse("2027-03-09T09:00Z");
  facts.hours = [hour];
  const its = { title: "Kept for later", topicId: null };
  facts.topics!.candidates = [
    { ...facts.topics!.candidates[0]!, ...its, selectedOnly: true },
  ];
  const cap = await capacity(db(), budget(), world.now);
  const taken = () => plan([facts], cap).slots[0]?.choice?.ranked ?? [];
  expect(taken()).toEqual([]);
  facts.promised = [{ hour: hour + DAY, ...its }];
  expect(taken()).toEqual([]);
  facts.promised = [{ hour, ...its }];
  expect(taken()).toMatchObject([its]);
});
