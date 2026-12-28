import { beforeEach, expect, test } from "vitest";
import { storedBudget } from "../src/ai-limits/service.js";
import { DayView } from "../src/autopilot/day-view.js";
import {
  autopilotChannel,
  channel,
  post,
  settings,
  video,
} from "../src/db/schema.js";
import { plannerWorld } from "./helpers/planner-world.js";

// V14-9 (#404, PRD FR-AP-8): every open window asks for the numbers in the menu
// again and again, so they must cost next to nothing, with a year of videos too.
const world = plannerWorld();
const DAY = 86_400_000;
let queries = 0;

beforeEach(() => {
  world.now = Date.parse("2027-03-08T09:30:00Z");
  const pool = world.pool() as { query: (...a: unknown[]) => unknown };
  const real = Object.getPrototypeOf(pool).query as typeof pool.query;
  pool.query = (...a) => (queries++, real.apply(pool, a));
});
const cost = async <T>(what: () => Promise<T>) => {
  queries = 0;
  const from = performance.now();
  const answer = await what();
  return { answer, queries, ms: performance.now() - from };
};

test("five channels with a year of videos: one query while nothing changes, and never an old answer", async () => {
  const ids: string[] = [];
  for (const name of ["a", "b", "c", "d", "e"]) {
    const channelId = await world.add(name, "UTC", {
      ...{ topic: "me", variety: true },
    });
    ids.push(channelId);
    const made = await world
      .db()
      .insert(video)
      .values(
        Array.from({ length: 365 }, (_, i) => ({
          ...{ channelId, status: "done" as const },
          title: `The story of thing number ${i} and why it matters`,
          topic: { type: "text" as const, text: `All about thing ${i}` },
          createdAt: new Date(world.now - i * DAY),
        })),
      )
      .returning({ id: video.id });
    await world
      .db()
      .insert(post)
      .values(
        made.map(({ id }, i) => ({
          ...{ videoId: id, channelId, platform: "instagram" as const },
          plannedAt: new Date(world.now - i * DAY),
          postedAt: new Date(world.now - i * DAY),
          state: "handed" as const,
        })),
      );
  }
  const view = new DayView(
    world.db(),
    (now) => storedBudget(world.db(), now),
    () => world.now,
  );
  const first = await cost(() => view.page());
  expect(first.answer.asks).toHaveLength(5);
  // The menu of many windows, for minutes; and the page within its minute.
  world.now += 50_000;
  const light = await cost(() => view.count());
  const again = await cost(() => view.page());
  expect([light.queries, again.queries]).toEqual([1, 1]);
  expect(light.answer).toMatchObject({
    ...{ steps: 0, notes: 0, planned: 0 },
    ...{ stopped: { all: false, at: null, posting: false } },
  });
  expect(light.answer.asks).toEqual(first.answer.asks);
  // The time passes on the page.
  world.now += 10_000;
  const full = await cost(() => view.page());
  expect(full.queries).toBeGreaterThan(5);
  if (process.env.SAY)
    process.stderr.write(
      `${JSON.stringify([first, light, full].map((c) => [c.queries, Math.round(c.ms)]))}\n`,
    );

  // What the owner does, and what happens, is there at once.
  await world.planner().leave(ids[0]!, {
    ...{ hour: light.answer.asks[0]!.hour, decision: null, empty: true },
  });
  expect((await view.count()).asks).not.toEqual(light.answer.asks);
  await world.db().update(autopilotChannel).set({ on: false });
  expect((await view.count()).asks).toEqual([]);
  await world.db().update(autopilotChannel).set({ on: true });
  await world
    .db()
    .update(channel)
    .set({ archivedAt: new Date(world.now) });
  expect((await view.count()).asks).toEqual([]);
  await world
    .db()
    .update(settings)
    .set({ stoppedAt: new Date(world.now), postingStopped: true });
  expect((await view.count()).stopped).toEqual({
    ...{ all: true, at: new Date(world.now).toISOString(), posting: true },
  });

  // Ten windows at once read it once.
  world.now += 10 * 60_000;
  const many = await cost(() =>
    Promise.all(Array.from({ length: 10 }, () => view.count())),
  );
  expect(many.queries).toBeLessThan(10 + 45);
});

test("a read that failed is tried again by the next who asks", async () => {
  let fails = true;
  const view = new DayView(
    world.db(),
    async () => {
      if (fails) throw new Error("away");
      return world.budget();
    },
    () => world.now,
  );
  await expect(view.count()).rejects.toThrow("away");
  fails = false;
  expect(await view.count()).toMatchObject({ asks: [], notes: 0 });
});

test("what is kept ends with the last moment for an answer, in the menu as on the page", async () => {
  await world.add("a", "UTC", { topic: "me" });
  const at = (time: string) => (world.now = Date.parse(`2027-03-09T${time}Z`));
  const view = new DayView(
    world.db(),
    async () => world.budget(),
    () => world.now,
  );
  const hours = async () => [
    (await view.count()).asks[0]!.hour,
    (await view.page()).asks[0]!.hour,
  ];
  at("08:59:30");
  expect(new Set(await hours())).toEqual(new Set(["2027-03-09T12:00:00.000Z"]));
  at("09:00:00");
  expect(new Set(await hours())).toEqual(new Set(["2027-03-09T12:00:00.000Z"]));
  at("09:00:01");
  expect(new Set(await hours())).toEqual(new Set(["2027-03-10T12:00:00.000Z"]));
});
