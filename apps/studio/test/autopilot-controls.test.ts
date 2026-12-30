import { TopicLibraryQuery } from "@media/schema";
import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import type { Planner } from "../src/autopilot/planner.js";
import { selectionsIn } from "../src/autopilot/selection.js";
import { previewWeek } from "../src/autopilot/week.js";
import {
  autopilot,
  autopilotChannel,
  settings,
  topicHistory,
  trendScan,
  trendTopic,
  video,
} from "../src/db/schema.js";
import { buildServer } from "../src/index.js";
import { TopicLibrary } from "../src/trends/library.js";
import { plannerWorld } from "./helpers/planner-world.js";

// V15-11 (#447): the owner moves, removes and starts what is planned. FR-AP-2, FR-AP-6, FR-TP-2.

const DAY = 86_400_000;
const world = plannerWorld();
const { db, planner } = world;
/** Monday 8 March 2027, 21:00 UTC. The hours are at 12:00. */
const TUE = Date.parse("2027-03-09T12:00Z");
const [WED, THU, FRI] = [TUE + DAY, TUE + 2 * DAY, TUE + 3 * DAY];
const iso = (at: number) => new Date(at).toISOString();
/** The limits are not known: no video begins by itself. */
const waiting = () =>
  planner({ budget: async () => ({ ...world.budget(), limits: null }) });

/** Five found topics, the best first, and no ideas of the owner's own. */
async function add(slug: string, over: Parameters<typeof world.add>[2] = {}) {
  const id = await world.add(slug, "UTC", { ideas: [], ...over });
  const [scan] = await db()
    .insert(trendScan)
    .values({
      ...{ channelId: id, status: "done", input: {} as never },
      ...{ date: iso(world.now).slice(0, 10) },
      ...{ createdAt: new Date(world.now), completedAt: new Date(world.now) },
    })
    .returning();
  const titles = ["amber", "cactus", "dolphin", "ember", "forest"];
  const rows = await db()
    .insert(trendTopic)
    .values(
      titles.map((title, i) => ({
        ...{ scanId: scan!.id, channelId: id, title, score: 95 - i },
        ...{ rank: i + 1, url: `https://example.org/${title}`, signal: "" },
        ...{ createdAt: new Date(world.now), why: "w", angle: "a" },
        source: { type: "hacker_news" as const },
        keys: [`title:${title}`],
        mark: {
          ...{ subject: title, area: "", sensitive: "none" as const },
          ...{ asked: [], never: [], reason: "" },
        },
      })),
    )
    .returning();
  const topic = (title: string) => ({
    title,
    topicId: rows.find((r) => r.title === title)!.id,
  });
  return { id, topic };
}
const seen = (id: string, hour: number) => world.seen(id, iso(hour));
/** By hour, what is stored as selected. */
const selected = async (id: string) =>
  Object.fromEntries(
    [...(await selectionsIn(db(), id, new Date(world.now)))].map(([h, s]) => [
      iso(h).slice(8, 10),
      `${s.title} ${s.state} ${s.actor}`,
    ]),
  );
const hourOf = async (id: string, hour: number) =>
  (await previewWeek(db(), id, {}, world.now)).hours.find(
    (h) => h.hour === iso(hour),
  );
const historyOf = async (topicId: string) =>
  (
    await db()
      .select()
      .from(topicHistory)
      .where(eq(topicHistory.topicId, topicId))
      .orderBy(topicHistory.id)
  ).map((h) => [h.kind, h.actor, h.data.code]);
const sensitive = (topicId: string) =>
  db()
    .update(trendTopic)
    .set({
      mark: {
        ...{ subject: "amber", area: "", sensitive: "death_disaster" },
        ...{ asked: [], never: [], reason: "" },
      },
    })
    .where(eq(trendTopic.id, topicId));
/** How many of them were done; the others were refused as conflicts. */
async function oneOf(all: Promise<unknown>[]) {
  const done = await Promise.allSettled(all);
  for (const d of done)
    if (d.status === "rejected")
      expect((d.reason as Error).constructor.name).toBe("ConflictError");
  return done.filter((d) => d.status === "fulfilled").length;
}

test("a topic moves with its lock, in one step; what the other hour had gives way", async () => {
  const { id, topic } = await add("moves");
  const p = waiting();
  await p.pick(id, {
    ...{ ...(await seen(id, WED)), ...topic("amber"), state: "locked" },
  });
  await p.pick(id, { ...(await seen(id, FRI)), ...topic("cactus") });
  await p.move(id, {
    ...{ ...(await seen(id, WED)), ...topic("amber") },
    to: await seen(id, FRI),
  });
  const now = await selected(id);
  expect(now["12"]).toBe("amber locked owner");
  expect(now["10"]).toMatch(/provisional autopilot$/);
  expect(Object.values(now).filter((s) => s.startsWith("amber"))).toHaveLength(
    1,
  );
  expect(await historyOf(topic("amber").topicId)).toContainEqual([
    ...["selection_released", "owner", "chosen_elsewhere"],
  ]);
  expect(await historyOf(topic("cactus").topicId)).toContainEqual([
    ...["selection_replaced", "owner", "owner"],
  ]);
});

test("what the Autopilot only had in mind moves too, and is the owner's then", async () => {
  const { id, topic } = await add("moves-plan");
  const p = waiting();
  await p.run();
  expect((await selected(id))["09"]).toBe("amber provisional autopilot");
  await p.move(id, {
    ...{ ...(await seen(id, TUE)), ...topic("amber") },
    to: await seen(id, THU),
  });
  expect(await selected(id)).toMatchObject({
    ...{ "09": "cactus provisional autopilot", "11": "amber confirmed owner" },
  });
});

test("a move that cannot be kept changes nothing: no half release", async () => {
  const { id, topic } = await add("atomic");
  const p = waiting();
  await p.pick(id, { ...(await seen(id, WED)), ...topic("amber") });
  await p.leave(id, { ...(await seen(id, THU)), empty: true });
  const byHand = await world.byHand(id, new Date(FRI));
  const from = { ...(await seen(id, WED)), ...topic("amber") };
  const before = await world.lines();
  const history = await historyOf(topic("amber").topicId);
  for (const [hour, why] of [
    [THU, "not free any more"],
    [FRI, "not free any more"],
    // No posting hour at all, and one that is over.
    [FRI + 3_600_000, "not free any more"],
    [TUE - 7 * DAY, "not free any more"],
  ] as const)
    await expect(
      p.move(id, { ...from, to: await seen(id, hour) }),
    ).rejects.toThrow(why);
  // Old pages, of either hour, and a topic that is not there.
  await expect(
    p.move(id, { ...from, decision: 1, to: await seen(id, TUE) }),
  ).rejects.toThrow("changed since");
  await expect(
    p.move(id, { ...from, to: { hour: iso(TUE), decision: 1 } }),
  ).rejects.toThrow("changed since");
  await expect(
    p.move(id, { ...from, ...topic("ember"), to: await seen(id, TUE) }),
  ).rejects.toThrow("changed since");
  expect(await world.lines()).toEqual(before);
  expect(await historyOf(topic("amber").topicId)).toEqual(history);
  await db().delete(video).where(eq(video.id, byHand));
});

test("what the owner was promised to see first stays so in the other hour", async () => {
  const { id, topic } = await add("promise", {
    ...{ sensitive: "ask", byHand: false, before: "stop", gentle: 0 },
  });
  await world.connect(id);
  const amber = topic("amber");
  await sensitive(amber.topicId);
  const p = waiting();
  await p.run();
  expect((await selected(id))["09"]).toBe("amber awaiting_approval autopilot");
  await p.move(id, {
    ...{ ...(await seen(id, TUE)), ...amber },
    to: await seen(id, WED),
  });
  // Found harmless since: their yes is still asked for.
  await db()
    .update(trendTopic)
    .set({ mark: null })
    .where(eq(trendTopic.id, amber.topicId));
  expect(await hourOf(id, WED)).toMatchObject({
    ...{ topic: "amber", chosen: true, yes: true, yesWhy: "promised" },
  });
});

test("out of the plan it stays out, until the owner chooses it again", async () => {
  const { id, topic } = await add("removes");
  const p = waiting();
  await p.run();
  await p.remove(id, { ...(await seen(id, TUE)), ...topic("amber") });
  const plan = async () => JSON.stringify(await selected(id));
  expect((await selected(id))["09"]).toBe("cactus provisional autopilot");
  expect(await plan()).not.toContain("amber");
  const [row] = await db()
    .select()
    .from(trendTopic)
    .where(eq(trendTopic.id, topic("amber").topicId));
  expect(row!.status).toBe("new");
  const { ideas } = await previewWeek(db(), id, {}, world.now);
  expect(ideas.find((i) => i.title === "amber")!.leftOut).toBe("removed");
  // Not only while that hour is ahead.
  world.now += 2 * DAY;
  await p.run();
  expect(await plan()).not.toContain("amber");
  await p.pick(id, { ...(await seen(id, FRI)), ...topic("amber") });
  expect((await selected(id))["12"]).toBe("amber confirmed owner");
  // Taken back in the ordinary way it is one of all again.
  await p.release(id, await seen(id, FRI));
  expect(await plan()).toContain("amber provisional");
});

test("the library says what the planner does with a removed topic: list, filter, detail, and back", async () => {
  const { id, topic } = await add("agrees");
  const p = waiting();
  await p.run();
  const { topicId } = topic("amber");
  const library = new TopicLibrary(db(), () => new Date(world.now));
  const listed = async (eligibility: "eligible" | "ineligible") =>
    (
      await library.list(
        TopicLibraryQuery.parse({ channelId: id, eligibility }),
      )
    ).items.map((i) => i.title);
  const says = async () => {
    const { eligible, removed } = (await library.detail(id, topicId)).topic;
    // Chosen for a later hour, it is not among the ideas of the first.
    const planner = (await previewWeek(db(), id, {}, world.now)).ideas.find(
      (i) => i.title === "amber",
    );
    expect(planner?.leftOut === "removed").toBe(removed);
    expect((await listed("eligible")).includes("amber")).toBe(eligible);
    expect((await listed("ineligible")).includes("amber")).toBe(!eligible);
    return { eligible, removed };
  };
  expect(await says()).toEqual({ eligible: true, removed: false });
  await p.remove(id, { ...(await seen(id, TUE)), ...topic("amber") });
  expect(await says()).toEqual({ eligible: false, removed: true });
  expect(await listed("ineligible")).toEqual(["amber"]);
  // By hand it can still have an hour, and is one of all again after that.
  await p.pick(id, { ...(await seen(id, THU)), ...topic("amber") });
  expect(await says()).toEqual({ eligible: true, removed: false });
  await p.release(id, await seen(id, THU));
  expect(await says()).toEqual({ eligible: true, removed: false });
  // Too old, its age is the reason, and it cannot be scheduled.
  await p.remove(id, { ...(await seen(id, TUE)), ...topic("amber") });
  await db()
    .update(trendTopic)
    .set({ createdAt: new Date(world.now - 60 * DAY) })
    .where(eq(trendTopic.id, topicId));
  expect((await library.detail(id, topicId)).topic).toMatchObject({
    ...{ eligible: false, removed: false },
  });
});

test("an own idea taken out stays out, whatever its capitals, until it is given again", async () => {
  const id = await world.add("idea", "UTC", { ideas: ["Amber", "cactus"] });
  const p = waiting();
  await p.run();
  const its = { title: "Amber", topicId: null };
  await p.remove(id, { ...(await seen(id, TUE)), ...its });
  expect((await hourOf(id, TUE))!.topic).toBe("cactus");
  expect(JSON.stringify(await selected(id))).not.toContain("Amber");
  await p.give(id, { ...(await seen(id, WED)), title: "amber" });
  expect((await selected(id))["10"]).toBe("amber confirmed owner");
  await p.release(id, await seen(id, WED));
  expect(JSON.stringify(await selected(id))).toContain("amber provisional");
});

test("any topic that fits can be scheduled, not only the best three", async () => {
  const { id, topic } = await add("schedule");
  await waiting().pick(id, { ...(await seen(id, TUE)), ...topic("forest") });
  expect((await selected(id))["09"]).toBe("forest confirmed owner");
});

test("in a full week the owner's choice keeps its place, and an Autopilot's plan gives way", async () => {
  const { id, topic } = await add("full", { maxPerWeek: 1 });
  const p = waiting();
  await p.run();
  expect(await selected(id)).toMatchObject({
    "09": "amber provisional autopilot",
  });
  expect((await hourOf(id, THU))!.empty).toBe("weekly_maximum");
  await p.move(id, {
    ...{ ...(await seen(id, TUE)), ...topic("amber") },
    to: await seen(id, THU),
  });
  const week = async () =>
    Object.entries(await selected(id)).filter(([day]) => day < "15");
  expect(await week()).toEqual([["11", "amber confirmed owner"]]);
  // No second one of theirs fits the week, and nothing of the first is lost.
  await expect(
    p.pick(id, { ...(await seen(id, FRI)), ...topic("cactus") }),
  ).rejects.toThrow("its videos for that week");
  expect(await week()).toEqual([["11", "amber confirmed owner"]]);
  // Another hour for the same one does.
  await p.move(id, {
    ...{ ...(await seen(id, THU)), ...topic("amber") },
    to: await seen(id, FRI),
  });
  expect(await week()).toEqual([["12", "amber confirmed owner"]]);
});

test("start now: the video of a later hour is made at once, for that hour, and once", async () => {
  const { id, topic } = await add("starts", { make: "day" });
  const p = planner();
  await p.run();
  expect(await world.starts()).toHaveLength(0);
  const its = { ...(await seen(id, THU)), ...topic("dolphin") };
  expect(
    await oneOf([
      p.startNow(id, its),
      p.startNow(id, its),
      p.startNow(id, its),
    ]),
  ).toBe(1);
  const starts = await world.starts();
  expect(starts.map((s) => s.hour?.getTime())).toEqual([THU]);
  const [row] = await db()
    .select()
    .from(trendTopic)
    .where(eq(trendTopic.id, topic("dolphin").topicId));
  expect(row).toMatchObject({ status: "used", videoId: starts[0]!.videoId });
  expect(world.problems).toEqual([]);
});

test.each<[string, string, (id: string) => Promise<unknown>]>([
  [
    "the Stop for everything",
    "Everything is stopped",
    () =>
      db()
        .update(settings)
        .set({ stoppedAt: new Date(), postingStopped: true }),
  ],
  [
    "a pause",
    "is paused",
    (id) =>
      db()
        .update(autopilotChannel)
        .set({ pausedAt: new Date() })
        .where(eq(autopilotChannel.channelId, id)),
  ],
  [
    "the switch",
    "is off",
    (id) =>
      db()
        .update(autopilotChannel)
        .set({ on: false })
        .where(eq(autopilotChannel.channelId, id)),
  ],
  [
    "the AI limits",
    "AI limits leave no room",
    async () => {
      world.used = 99;
    },
  ],
])(
  "start now is held back by %s, and changes nothing",
  async (_, why, hold) => {
    const { id, topic } = await add("held", { make: "day" });
    await waiting().run();
    await hold(id);
    const before = await world.lines();
    await expect(
      planner().startNow(id, { ...(await seen(id, WED)), ...topic("cactus") }),
    ).rejects.toThrow(why);
    expect(await world.lines()).toEqual(before);
    expect(await world.starts()).toHaveLength(0);
  },
);

test("start now counts against the daily maximum, over all channels", async () => {
  await db().insert(autopilot).values({ id: 1, dailyMax: 1 });
  const { id, topic } = await add("daily", { make: "day" });
  const p = planner();
  await p.run();
  await p.startNow(id, { ...(await seen(id, WED)), ...topic("cactus") });
  await expect(
    p.startNow(id, { ...(await seen(id, THU)), ...topic("dolphin") }),
  ).rejects.toThrow("used up");
  expect(await world.starts()).toHaveLength(1);
});

test("start now of a sensitive topic waits for the owner's yes at the end", async () => {
  const { id, topic } = await add("start-ask", {
    ...{ make: "day", sensitive: "ask" },
  });
  await sensitive(topic("amber").topicId);
  const p = planner();
  await p.run();
  await p.startNow(id, { ...(await seen(id, TUE)), ...topic("amber") });
  expect(await world.starts()).toMatchObject([{ sensitive: true }]);
});

test("at one moment only one answer about an hour counts, and no topic gets two hours", async () => {
  const { id, topic } = await add("races", { make: "day" });
  const p = planner();
  const race = async (
    ...answers: ((p: Planner) => Promise<unknown>)[]
  ): Promise<void> => {
    expect(await oneOf(answers.map((a) => a(p)))).toBe(1);
    const held = Object.values(await selected(id)).map((s) => s.split(" ")[0]);
    expect(new Set(held).size).toBe(held.length);
  };
  const amber = topic("amber");
  await p.pick(id, { ...(await seen(id, WED)), ...amber });
  let from = { ...(await seen(id, WED)), ...amber };
  const thu = await seen(id, THU);
  const fri = await seen(id, FRI);
  await race(
    (p) => p.move(id, { ...from, to: thu }),
    (p) => p.move(id, { ...from, to: fri }),
    (p) => p.remove(id, from),
    (p) => p.startNow(id, from),
  );
  const cactus = topic("cactus");
  const sat = await seen(id, FRI + DAY);
  await p.pick(id, { ...sat, ...cactus });
  from = { ...(await seen(id, FRI + DAY)), ...cactus };
  const [sun, mon] = [
    await seen(id, FRI + 2 * DAY),
    await seen(id, FRI + 3 * DAY),
  ];
  await race(
    (p) => p.move(id, { ...from, to: sun }),
    (p) => p.move(id, { ...from, to: mon }),
  );
  expect(world.problems).toEqual([]);
});

test("the routes: a stale or unsaid decision is refused, and so is the same hour", async () => {
  const { id, topic } = await add("routes");
  const p = waiting();
  await p.pick(id, { ...(await seen(id, WED)), ...topic("amber") });
  const app = buildServer({ db: db(), planner: p });
  const post = async (what: string, payload: object) =>
    (
      await app.inject({
        method: "POST",
        url: `/api/channels/${id}/autopilot/${what}`,
        payload,
      })
    ).statusCode;
  try {
    const old = { hour: iso(WED), decision: null, ...topic("amber") };
    const unsaid = { hour: iso(WED), ...topic("amber") };
    const to = await seen(id, FRI);
    for (const what of ["move", "remove", "start"]) {
      expect(await post(what, { ...old, ...(what === "move" && { to }) })).toBe(
        409,
      );
      expect(await post(what, unsaid)).toBe(409);
    }
    const now = { ...(await seen(id, WED)), ...topic("amber") };
    expect(await post("move", { ...now, to: await seen(id, WED) })).toBe(422);
    expect(await post("move", { ...now, to: { hour: iso(FRI) } })).toBe(422);
    expect(await post("start", now)).toBe(409);
    expect(await post("move", { ...now, to })).toBe(200);
    expect(
      await post("remove", { ...(await seen(id, FRI)), ...topic("amber") }),
    ).toBe(200);
  } finally {
    await app.close();
  }
});
