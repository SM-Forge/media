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
    expect(result.json().hours[0].topic).toBe("An unsaved idea");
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
    hour: slot.hour,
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
