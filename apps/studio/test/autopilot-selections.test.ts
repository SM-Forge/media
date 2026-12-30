import {
  DEFAULT_DISCOVERY,
  type DiscoveryPreferences,
  type TopicSelection,
} from "@media/schema";
import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { selectionsIn } from "../src/autopilot/selection.js";
import { previewWeek } from "../src/autopilot/week.js";
import {
  autopilotChannel,
  channel,
  channelDiscovery,
  topicHistory,
  trendScan,
  trendTopic,
} from "../src/db/schema.js";
import { buildServer } from "../src/index.js";
import {
  topicSelected,
  topicSelectionState,
} from "../src/trends/eligibility.js";
import { plannerWorld } from "./helpers/planner-world.js";

// V15-10 (#446): what is selected for an hour, and what a search may change of it.

const DAY = 86_400_000;
const world = plannerWorld();
const { db, planner } = world;
/** Monday 8 March 2027, 21:00 UTC. The hours are at 12:00; each is made the evening before, from 20:00. */
const TUE = Date.parse("2027-03-09T12:00Z");
const WED = TUE + DAY;
const iso = (at: number) => new Date(at).toISOString();
/** How full the AIs are is not known: everything is selected, and no video begins. */
const waiting = () =>
  planner({ budget: async () => ({ ...world.budget(), limits: null }) });

const add = async (
  slug: string,
  over: Parameters<typeof world.add>[2] = {},
) => {
  const id = await world.add(slug, "UTC", { ideas: [], ...over });
  await db()
    .update(channel)
    .set({ topicSources: [{ type: "hacker_news" }] as never })
    .where(eq(channel.id, id));
  return id;
};
const prefer = (channelId: string, its: Partial<DiscoveryPreferences>) =>
  db()
    .insert(channelDiscovery)
    .values({
      ...{ ...DEFAULT_DISCOVERY, channelId, dailyScan: true },
      ...{ scanTime: "05:30", ...its },
    });
let rank = 0;
async function search(
  channelId: string,
  at: number,
  topics: Record<string, number>,
  status: "done" | "failed" | "running" = "done",
) {
  const createdAt = new Date(at);
  const [scan] = await db()
    .insert(trendScan)
    .values({
      ...{ channelId, status, createdAt, input: {} as never },
      date: iso(at).slice(0, 10),
      completedAt: status === "done" ? createdAt : null,
    })
    .returning();
  const ids: Record<string, string> = {};
  for (const [title, score] of Object.entries(topics)) {
    const [row] = await db()
      .insert(trendTopic)
      .values({
        ...{ scanId: scan!.id, channelId, title, score, createdAt },
        ...{ rank: ++rank, url: "https://example.org/a", signal: "" },
        ...{ source: { type: "hacker_news" }, why: "w", angle: "a" },
        keys: [`title:${title}`],
        mark: {
          ...{ subject: title, area: "", sensitive: "none" },
          ...{ asked: [], never: [], reason: "" },
        },
      })
      .returning();
    ids[title] = row!.id;
  }
  return ids;
}
const selected = async (id: string, hour: number) => {
  const its = (await selectionsIn(db(), id, new Date(world.now))).get(hour);
  return its && [its.title, its.state, its.actor];
};
const hourOf = async (id: string, hour: number) =>
  (await previewWeek(db(), id, {}, world.now)).hours.find(
    (h) => h.hour === iso(hour),
  )!;
const pick = async (
  id: string,
  hour: number,
  title: string,
  topicId: string | null,
  state?: "confirmed" | "locked",
) =>
  waiting().pick(id, {
    ...(await world.seen(id, iso(hour))),
    ...{ title, topicId, ...(state && { state }) },
  });
const historyOf = async (topicId: string) =>
  (
    await db()
      .select()
      .from(topicHistory)
      .where(eq(topicHistory.topicId, topicId))
      .orderBy(topicHistory.id)
  ).map((h) => [h.kind, h.actor, h.data.code]);

test("a search replaces what is provisional and says why; what is confirmed or locked stays, also past its days", async () => {
  const id = await add("refresh");
  const { amber, cactus, dolphin } = await search(id, world.now, {
    amber: 95,
    cactus: 90,
    dolphin: 85,
  });
  await waiting().run();
  expect(await selected(id, TUE)).toEqual([
    "amber",
    "provisional",
    "autopilot",
  ]);
  expect(await selected(id, WED)).toEqual([
    "cactus",
    "provisional",
    "autopilot",
  ]);
  const lines = await world.lines();
  await waiting().run();
  expect(await world.lines()).toEqual(lines);

  // The Autopilot had it in mind for Tuesday: the owner may still give it to another day.
  await pick(id, WED, "amber", amber!, "locked");
  await pick(id, TUE + 2 * DAY, "dolphin", dolphin!);
  expect(await selected(id, TUE)).toEqual([
    "cactus",
    "provisional",
    "autopilot",
  ]);

  // A better one about the same subject, and a better one at all.
  await search(id, world.now + 60_000, { "amber again": 99, ember: 98 });
  await db()
    .update(trendTopic)
    .set({
      mark: {
        ...{ subject: "amber", area: "", sensitive: "none" },
        ...{ asked: [], never: [], reason: "" },
      },
    })
    .where(eq(trendTopic.title, "amber again"));
  // And both of the owner's are past their days of eligibility.
  for (const old of [amber!, dolphin!])
    await db()
      .update(trendTopic)
      .set({ createdAt: new Date(world.now - 60 * DAY) })
      .where(eq(trendTopic.id, old));
  await waiting().run();
  expect(await selected(id, WED)).toEqual(["amber", "locked", "owner"]);
  expect(await hourOf(id, WED)).toMatchObject({ topic: "amber", ask: false });
  expect(await hourOf(id, TUE + 2 * DAY)).toMatchObject({
    ...{ topic: "dolphin", chosen: true },
    selection: { state: "confirmed", actor: "owner" },
  });
  expect((await selected(id, TUE))![0]).not.toBe("cactus");
  expect(await historyOf(cactus!)).toContainEqual([
    ...["selection_replaced", "system", "better_topic"],
  ]);

  const states = await db()
    .select({
      title: trendTopic.title,
      state: topicSelectionState(new Date(world.now)),
    })
    .from(trendTopic)
    .where(topicSelected(new Date(world.now)));
  expect(states.sort((a, b) => a.title.localeCompare(b.title))).toEqual([
    { title: "amber", state: "locked" },
    { title: "dolphin", state: "confirmed" },
  ]);
});

test("lock, unlock and release by the route; an old page is refused; no topic for two hours", async () => {
  const id = await add("states");
  const { amber, cactus } = await search(id, world.now, {
    amber: 95,
    cactus: 90,
  });
  await pick(id, WED, "amber", amber!);
  await pick(id, WED, "amber", amber!, "locked");
  // Said without a state, it stays as it is.
  await pick(id, WED, "amber", amber!);
  expect(await selected(id, WED)).toEqual(["amber", "locked", "owner"]);
  await expect(pick(id, TUE, "amber", amber!)).rejects.toThrow("no longer");
  const old = await world.seen(id, iso(WED));
  await pick(id, WED, "amber", amber!, "confirmed");
  expect(await selected(id, WED)).toEqual(["amber", "confirmed", "owner"]);
  await expect(
    waiting().pick(id, { ...old, title: "cactus", topicId: cactus! }),
  ).rejects.toThrow("changed since");

  const app = buildServer({ db: db(), planner: waiting() });
  try {
    const release = async (payload: object) =>
      (
        await app.inject({
          method: "POST",
          url: `/api/channels/${id}/autopilot/release`,
          payload,
        })
      ).statusCode;
    expect(await release(old)).toBe(409);
    expect(await release(await world.seen(id, iso(WED)))).toBe(200);
    expect(await release(await world.seen(id, iso(WED)))).toBe(409);
  } finally {
    await app.close();
  }
  expect((await selected(id, WED))![2]).toBe("autopilot");
  expect((await historyOf(amber!)).map(([kind]) => kind)).toEqual([
    ...["chosen", "selection_locked", "selection_locked"],
    ...["selection_confirmed", "selection_released", "selection_provisional"],
  ]);
});

test.each<[string, boolean, "confirmed" | "locked", TopicSelection["actor"]]>([
  ["the setting holds it", true, "confirmed", "owner"],
  ["nothing holds it", false, "confirmed", "autopilot"],
  ["its lock holds it", false, "locked", "owner"],
])(
  "a confirmed topic that cannot be made any more: %s",
  async (_, lockConfirmed, state, actor) => {
    const id = await add("gone");
    await prefer(id, { lockConfirmed });
    const { amber } = await search(id, world.now, { amber: 95, cactus: 90 });
    await pick(id, TUE, "amber", amber!, state);
    await db()
      .update(trendTopic)
      .set({ status: "dismissed" })
      .where(eq(trendTopic.id, amber!));
    const its = await hourOf(id, TUE);
    expect(its).toMatchObject({ topic: "cactus", ask: actor === "owner" });
    await planner().run();
    const [start] = await world.starts();
    expect(!!start).toBe(actor === "autopilot");
    if (start)
      expect(await historyOf(amber!)).toContainEqual([
        ...["selection_replaced", "system", "dismissed"],
      ]);
    else expect((await selected(id, TUE))![2]).toBe("owner");
  },
);

test("a sensitive topic waits for approval; a Stop writes nothing", async () => {
  const id = await add("asks", { sensitive: "ask" });
  const { amber } = await search(id, world.now, { amber: 95 });
  await db()
    .update(trendTopic)
    .set({
      mark: {
        ...{ subject: "amber", area: "", sensitive: "death_disaster" },
        ...{ asked: [], never: [], reason: "" },
      },
    })
    .where(eq(trendTopic.id, amber!));
  await db()
    .update(autopilotChannel)
    .set({ pausedAt: new Date(world.now) });
  await planner().run();
  expect(await selected(id, TUE)).toBeUndefined();
  await db().update(autopilotChannel).set({ pausedAt: null });
  await planner().run();
  expect(await world.starts()).toHaveLength(0);
  expect(await selected(id, TUE)).toEqual([
    ...["amber", "awaiting_approval", "autopilot"],
  ]);
});

test("waits for the day's search; a failed one, or one too late, costs no hour and changes no plan", async () => {
  const id = await add("waits", { make: { daysBefore: 0, time: "05:00" } });
  await prefer(id, { waitForSearch: true });
  await search(id, world.now, { amber: 95 });
  expect(await hourOf(id, TUE)).toMatchObject({
    ...{ makeAt: "2027-03-09T05:30:00.000Z", warnings: ["waits_for_search"] },
    searchAt: "2027-03-09T05:30:00.000Z",
  });
  await waiting().run();
  const before = await selected(id, TUE);
  world.now = Date.parse("2027-03-09T05:10Z");
  await planner().run();
  world.now = Date.parse("2027-03-09T05:31Z");
  await planner().run();
  expect(await world.starts()).toHaveLength(0);
  await search(id, world.now, {}, "running");
  world.now += 60_000;
  expect((await hourOf(id, TUE)).reason).toBe("search_pending");
  await planner().run();
  expect(await world.starts()).toHaveLength(0);
  await db()
    .update(trendScan)
    .set({ status: "failed" })
    .where(eq(trendScan.status, "running"));
  expect(await selected(id, TUE)).toEqual(before);
  expect((await hourOf(id, TUE)).warnings).toEqual(["search_failed"]);
  await planner().run();
  expect(await world.starts()).toHaveLength(1);
});

test("a search that never comes: the making begins in time for the hour", async () => {
  const id = await add("late", { make: { daysBefore: 0, time: "05:00" } });
  await prefer(id, { waitForSearch: true, scanTime: "05:30" });
  await search(id, world.now, { amber: 95 });
  world.now = TUE - 3 * 3_600_000 - 11 * 60_000;
  await planner().run();
  expect(await world.starts()).toHaveLength(0);
  world.now += 60_000;
  await planner().run();
  expect(await world.starts()).toHaveLength(1);
});

test("older topics: as good as the others, only after them, or not at all", async () => {
  const id = await add("older");
  await search(id, world.now - DAY, { amber: 99 });
  await search(id, world.now, { cactus: 90 });
  const first = async () => (await hourOf(id, TUE)).topic;
  expect(await first()).toBe("amber");
  await prefer(id, { waitForSearch: true });
  expect(await first()).toBe("cactus");
  expect((await hourOf(id, WED)).topic).toBe("amber");
  await db().update(channelDiscovery).set({ olderFallback: false });
  expect((await hourOf(id, WED)).empty).toBe("no_topic");
});
