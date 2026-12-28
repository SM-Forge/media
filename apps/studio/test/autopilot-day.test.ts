import { randomUUID } from "node:crypto";
import { AutopilotDay } from "@media/schema";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";
import { logDecision } from "../src/autopilot/log.js";
import { autopilotDay } from "../src/autopilot/day.js";
import { AutopilotService } from "../src/autopilot/service.js";
import {
  autopilotChannel,
  autopilotDecision,
  autopilotStart,
  event,
  post,
  postingRun,
  postMessage,
  settings,
  step,
  trendScan,
  trendTopic,
  video,
} from "../src/db/schema.js";
import { Notifications } from "../src/index.js";
import {
  AutopilotMessages,
  noteSeen,
} from "../src/notify/autopilot-messages.js";
import type { Bot, Card } from "../src/notify/telegram.js";
import { ideas, plannerWorld } from "./helpers/planner-world.js";

// V14-9 (#404, PRD FR-AP-8, ADR-M29): the daily view, and what the owner is asked
// and told. No message at night, and none twice. The hours are 12:00 UTC.
const world = plannerWorld();
const { db, planner, add } = world;
const HOUR = 3_600_000;
const MIN = 60_000;
const at = (iso: string) => (world.now = Date.parse(iso));

let sent: { at: number; card: Card }[] = [];
let notes: { text: string; alert: boolean }[] = [];
let shown = new Map<number, Card>();
let online = true;
const ok = <T>(result: T) =>
  online
    ? ({ ok: true, result } as const)
    : ({ ok: false, status: 0 } as const);
const bot: Bot = {
  async send(card) {
    if (online) {
      sent.push({ at: world.now, card });
      shown.set(sent.length, card);
    }
    return ok(sent.length);
  },
  async edit(id, card) {
    if (online) shown.set(id, card);
    return ok(null);
  },
  clear: async (id) => ok(shown.delete(id)),
  async answer(_, text, alert) {
    notes.push({ text, alert });
    return ok(null);
  },
  updates: async () => ok([]),
};
/** Another one is another process of the Studio. */
const messages = (over = {}) =>
  new AutopilotMessages({
    db: db(),
    budget: async () => world.budget(),
    planner: planner(),
    service: new AutopilotService(db()),
    bot,
    studioUrl: "http://studio.invalid",
    log: { warn: () => {} },
    now: () => world.now,
    ...over,
  });
const day = async () =>
  AutopilotDay.parse(
    await autopilotDay(db(), { now: world.now, budget: world.budget() }),
  );
const heads = () => sent.map((s) => s.card.text.split("\n")[0]);
const datas = (card: Card) =>
  card.buttons.flat().flatMap((b) => ("data" in b ? [b] : []));
const press = async (data: string, messageId = 1) => {
  await messages().press({ id: randomUUID(), data, messageId });
  return notes.at(-1)!;
};
/** Every five minutes, as the Studio does, each time as after a restart. */
async function pass(ms: number, each = 30 * MIN) {
  for (const end = world.now + ms; world.now < end; world.now += each)
    await messages().run();
}
const found = async (
  channelId: string,
  title: string,
  score: number,
  sensitive: "none" | "death" = "none",
) => {
  const mark = {
    ...{ subject: title, area: title, sensitive },
    ...{ asked: [], never: [], reason: "" },
  };
  const [scan] = await db()
    .insert(trendScan)
    .values({
      channelId,
      date: "2027-03-08",
      input: {},
    } as unknown as typeof trendScan.$inferInsert)
    .returning();
  const [row] = await db()
    .insert(trendTopic)
    .values({
      ...{
        scanId: scan!.id,
        rank: 1,
        channelId,
        title,
        score,
        mark,
        keys: [title.toLowerCase()],
      },
      ...{
        url: `https://a.invalid/${randomUUID()}`,
        source: "rss",
        signal: "x",
      },
      ...{ angle: "", why: "Easy to show", createdAt: new Date(world.now) },
    } as unknown as typeof trendTopic.$inferInsert)
    .returning();
  return row!.id;
};
/** A video the Autopilot began for the next hour. */
async function begun(
  channelId: string,
  its: Partial<typeof autopilotStart.$inferInsert> = {},
  status: "in_progress" | "done" = "in_progress",
) {
  const [v] = await db()
    .insert(video)
    .values({
      ...{ channelId, status, title: "A film" },
      topic: { type: "text", text: "A film" },
    })
    .returning();
  await db()
    .insert(autopilotStart)
    .values({
      ...{ channelId, videoId: v!.id, startedAt: new Date(world.now) },
      ...{ hour: new Date("2027-03-09T12:00:00Z"), ...its },
    });
  return v!.id;
}

beforeEach(async () => {
  sent = [];
  notes = [];
  shown = new Map();
  online = true;
  await db().delete(postMessage);
  await db().delete(event);
  await db().delete(postingRun);
  at("2027-03-08T09:30:00Z");
});

describe("Ask me", () => {
  test("one question, told once in both places; a button answers it, an old one is refused", async () => {
    const id = await add("Paper Planes", "UTC", { topic: "me", make: "night" });
    const { asks, coming } = await day();
    expect(asks).toEqual([
      expect.objectContaining({
        channelId: id,
        hour: "2027-03-08T12:00:00.000Z".replace("08T", "09T"),
        until: "2027-03-09T09:00:00.000Z",
        sensitive: false,
      }),
    ]);
    expect(asks[0]!.options.map((o) => o.title)).toEqual(ideas.slice(0, 3));
    expect(coming.slice(0, 2).map((c) => c.is)).toEqual(["empty", "ask"]);

    await pass(5 * HOUR);
    expect(heads()).toEqual(["Paper Planes: pick the topic for tomorrow"]);
    const buttons = datas(sent[0]!.card);
    expect(buttons.map((b) => b.text)).toEqual([
      ...ideas.slice(0, 3).map((t, i) => `${i + 1}. ${t}`),
      "None of these",
    ]);
    const why = (await db().select().from(event)).map((e) => e.data.why);
    expect(why).toEqual(["topic"]);

    // The owner took it out of their list on the page: its button is old.
    await planner().refuse(id, { title: ideas[1]!, topicId: null });
    expect(await press(buttons[1]!.data)).toEqual({
      text: "This topic is not offered any more. Nothing was done.",
      alert: true,
    });
    expect(shown.get(1)!.text).not.toContain(ideas[1]);
    expect(shown.get(1)!.text).toContain(ideas[3]);
    expect(await press(buttons[2]!.data)).toEqual({
      text: `You picked “${ideas[2]}”`,
      alert: false,
    });
    expect(shown.get(1)!.buttons).toEqual([]);
    expect(await press(buttons[0]!.data)).toMatchObject({
      text: "This was settled already. Nothing was done.",
      alert: true,
    });
    expect(
      (await world.lines()).filter((d) => d.kind === "topic_chosen"),
    ).toHaveLength(1);
    // The next hour is another question, and the only new message.
    expect(heads()).toHaveLength(2);
    expect((await day()).asks[0]!.hour).toBe("2027-03-10T12:00:00.000Z");
    expect(
      (await db().select().from(event)).filter(
        (e) => e.type === "autopilot_asked" && !e.readAt,
      ),
    ).toHaveLength(1);
  });

  test("two presses at once choose once; a button of nobody's message is refused", async () => {
    await add("one", "UTC", { topic: "me" });
    await messages().run();
    const [a, b] = datas(sent[0]!.card);
    await Promise.all([press(a!.data), press(b!.data)]);
    expect(
      (await world.lines()).filter((d) => d.kind === "topic_chosen"),
    ).toHaveLength(1);
    expect(notes.filter((n) => !n.alert)).toHaveLength(1);
    expect(await press(`auto:${randomUUID()}:none`)).toMatchObject({
      alert: true,
    });
    expect(await press("auto:nonsense")).toMatchObject({ alert: true });
  });

  test("none of these leaves the hour empty, without a message after it; the owner can take that back", async () => {
    const id = await add("one", "UTC", { topic: "me" });
    await messages().run();
    await press(datas(sent[0]!.card).at(-1)!.data);
    expect(shown.get(1)!.text).toMatch(/^This hour stays empty/);
    const hour = "2027-03-09T12:00:00.000Z";
    const its = async () => (await day()).coming.find((c) => c.hour === hour);
    expect(await its()).toMatchObject({
      is: "empty",
      why: "You left it empty.",
    });
    await planner().leave(id, { hour, empty: true });
    await planner().leave(id, { hour, empty: false });
    expect(await its()).toMatchObject({ is: "ask" });
    await expect(planner().leave(id, { hour, empty: false })).rejects.toThrow(
      /changed/,
    );
    await planner().leave(id, { hour, empty: true });
    at("2027-03-09T12:30:00Z");
    await planner().run();
    expect(
      (await world.empty()).filter(([h]) => h === "2027-03-09T12:00"),
    ).toHaveLength(2);
    expect(world.messages).toEqual([]);
  });

  test("an hour that got no answer was told as a question, and not again", async () => {
    await add("one", "UTC", { topic: "me" });
    await planner().run();
    await messages().run();
    at("2027-03-09T08:00:00Z");
    await planner().run();
    // That of the first evening, which nobody could be asked about in time.
    expect(world.messages.splice(0)).toHaveLength(1);
    at("2027-03-09T12:30:00Z");
    await planner().run();
    expect((await world.empty()).at(-1)).toEqual([
      "2027-03-09T12:00",
      "no_answer",
    ]);
    expect(world.messages).toEqual([]);
    await messages().run();
    expect(shown.get(1)!.text).toMatch(/^This hour stays empty/);
  });
});

test("a sensitive topic: asked with yes and no, and a no takes the next one", async () => {
  const id = await add("Small Wonders", "UTC", { ideas: [], floor: 70 });
  const topicId = await found(id, "The rescue of 1939", 87, "death");
  await found(id, "Why old books smell", 83);
  const [ask] = (await day()).asks;
  expect(ask).toMatchObject({ sensitive: true });
  expect(ask!.options[0]).toMatchObject({ topicId, points: 87 });
  await messages().run();
  const [yes, no] = datas(sent[0]!.card);
  expect([yes!.text, no!.text]).toEqual(["Yes, make it", "Leave it out"]);
  await press(no!.data);
  expect((await day()).asks).toEqual([]);
  expect(
    (await db().select().from(trendTopic).where(eq(trendTopic.id, topicId)))[0]!
      .status,
  ).toBe("dismissed");
  expect((await day()).coming.find((c) => c.title)?.title).toBe(
    "Why old books smell",
  );
});

describe("a guardrail", () => {
  const cases: Record<string, [title: RegExp, set: () => Promise<unknown>]> = {
    no_topic: [
      /^Nothing good enough for tomorrow$/,
      async () => found(await add("nb", "UTC", { ideas: [] }), "Weak", 66),
    ],
    sensitive: [
      /^A sensitive topic was left out$/,
      async () => {
        const id = await add("nb", "UTC", { ideas: [], sensitive: "leave" });
        await found(id, "A hacked hospital", 95, "death");
        await found(id, "A code", 91);
      },
    ],
    account: [
      /^nb has no account to post to$/,
      () => add("nb", "UTC", { byHand: false }),
    ],
    limits: [
      /^The AI is used up until /,
      async () => {
        await add("nb", "UTC", { make: "now" });
        world.used = 100;
      },
    ],
    paused: [
      /^nb paused itself: 3 failures in a row$/,
      async () => {
        const id = await add("nb");
        await db()
          .update(autopilotChannel)
          .set({ pausedAt: new Date(world.now), failures: 3 })
          .where(eq(autopilotChannel.channelId, id));
        for (const title of ["One", "Two", "Three"])
          await db().transaction((tx) =>
            logDecision(tx, {
              ...{ kind: "video_failed", channelId: id },
              details: { title, step: "storyboard" },
            }),
          );
        await db()
          .update(autopilotDecision)
          .set({ at: new Date(world.now) });
      },
    ],
    sources: [
      /^Two sources contradict each other$/,
      async () => {
        const id = await add("nb");
        const videoId = await begun(id, {
          ...{ checkState: "asked", checkStep: "research" },
        });
        await db().transaction((tx) =>
          logDecision(tx, {
            ...{ kind: "sources_asked", channelId: id, videoId },
            details: { title: "A film", why: "contradict" },
          }),
        );
        await db()
          .update(autopilotDecision)
          .set({ at: new Date(world.now) });
      },
    ],
    film: [
      /^A film is broken and was not posted$/,
      async () => {
        const id = await add("nb");
        const videoId = await begun(
          id,
          { yes: { instagram: "x" }, yesAt: new Date(world.now) },
          "done",
        );
        await db().transaction((tx) =>
          logDecision(tx, {
            ...{ kind: "film_blocked", channelId: id, videoId },
            details: { title: "A film", faults: ["unreadable"] },
          } as never),
        );
        await db()
          .update(autopilotDecision)
          .set({ at: new Date(world.now) });
      },
    ],
    asleep: [
      /^The Studio was asleep or off$/,
      async () => {
        await add("nb");
        await db()
          .insert(postingRun)
          .values({
            ...{ id: 1, seenAt: new Date(world.now) },
            awayFrom: new Date(world.now - 9 * HOUR),
            awayTo: new Date(world.now - HOUR),
          } as never)
          .onConflictDoNothing();
      },
    ],
  };
  test.each(Object.entries(cases))(
    "%s: on the page, and one message for it, the same after a restart",
    async (kind, [title, set]) => {
      await set();
      const its = (await day()).notes.filter((n) => n.kind === kind);
      expect(its).toHaveLength(1);
      expect(its[0]!.title).toMatch(title);
      await pass(6 * HOUR);
      expect(heads().filter((h) => title.test(h!))).toHaveLength(1);
      // Read on the page: gone there, and in Telegram nothing new.
      await noteSeen(db(), its[0]!.key, world.now);
      expect((await day()).notes.filter((n) => n.key === its[0]!.key)).toEqual(
        [],
      );
      await pass(2 * HOUR);
      expect(heads().filter((h) => title.test(h!))).toHaveLength(1);
    },
  );
  test.each(Object.entries(cases))(
    "%s: that begins at night is told in the morning, once",
    async (_, [title, set]) => {
      at("2027-03-08T22:00:00Z");
      await set();
      await pass(8.5 * HOUR);
      expect(sent).toEqual([]);
      if (world.used) world.used = 100;
      at("2027-03-09T07:00:00Z");
      await pass(2 * HOUR);
      expect(heads().filter((h) => title.test(h!)).length).toBeLessThanOrEqual(
        1,
      );
      for (const s of sent) {
        const hour = new Date(s.at).getUTCHours();
        expect(hour >= 7 && hour < 22).toBe(true);
      }
      expect(new Set(heads()).size).toBe(sent.length);
    },
  );

  test("the week's share: said once for all channels, with the hours it costs", async () => {
    await add("nb", "UTC", { make: "now" });
    await add("sw", "UTC", { make: "now" });
    const budget = world.budget();
    for (const agent of ["claude-cli", "codex-cli"] as const)
      budget.limits![agent]!.week = {
        used: 71,
        reset: Date.parse("2027-03-12T03:00:00Z"),
      };
    const { notes: all } = await autopilotDay(db(), { now: world.now, budget });
    expect(all).toHaveLength(1);
    expect(all[0]!.title).toBe("Your weekly share of the AI is used");
    expect(all[0]!.text).toContain("before Fri 12 Mar at 03:00");
    expect(all[0]!.text).toContain("nb, Tue 9 Mar at 12:00");
    const run = () => messages({ budget: async () => budget }).run();
    await run();
    // A reading that is not there for a moment ends nothing.
    await messages({
      budget: async () => ({ ...budget, limits: null }),
    }).run();
    await run();
    expect(heads()).toEqual(["Your weekly share of the AI is used"]);
  });

  test("the owner makes one that was left out, for once, and it waits for their yes", async () => {
    const id = await add("nb", "UTC", { ideas: [], sensitive: "leave" });
    const topicId = await found(id, "A hacked hospital", 95, "death");
    await found(id, "Weak", 60);
    const [n] = (await day()).notes;
    expect(n).toMatchObject({ kind: "no_topic" });
    const hour = "2027-03-09T12:00:00.000Z";
    await planner().pick(id, { hour, title: "A hacked hospital", topicId });
    expect((await day()).coming.find((c) => c.hour === hour)).toMatchObject({
      ...{ title: "A hacked hospital", is: "needs_yes" },
    });
    at("2027-03-08T21:00:00Z");
    await planner().run();
    expect((await world.starts())[0]).toMatchObject({ sensitive: true });
    // Its rule is as it was.
    expect((await day()).coming.find((c) => c.hour > hour)!.is).toBe("empty");
  });

  test("the owner's own topic goes first; one that is on their never list does not", async () => {
    const id = await add("nb", "UTC", {
      ideas: ["later"],
      never: ["politics"],
    });
    const hour = "2027-03-09T12:00:00.000Z";
    await expect(
      planner().give(id, { hour, title: "politics today" }),
    ).rejects.toThrow("“politics” is on your");
    await planner().give(id, { hour, title: "Why the sky is dark" });
    const { coming } = await day();
    expect(coming.find((c) => c.hour === hour)!.title).toBe(
      "Why the sky is dark",
    );
    await expect(
      planner().give(id, {
        hour: "2027-03-08T11:00:00.000Z",
        title: "Too late",
      }),
    ).rejects.toThrow();
    expect(
      (await world.lines()).filter((d) => d.kind === "topic_chosen"),
    ).toHaveLength(1);
  });
});

test("a step that waits or failed is said once; the usual message for it is not sent", async () => {
  const id = await add("nb", "UTC", { script: true });
  const videoId = await begun(id);
  await db()
    .insert(step)
    .values([{ videoId, kind: "script", version: 1, status: "waiting_owner" }]);
  const said: string[] = [];
  let soon = 0;
  const usual = new Notifications(
    db(),
    async (t) => !!said.push(t),
    "http://studio.invalid",
    { warn: () => {} },
    () => soon++,
  );
  usual.handle({ type: "gate", videoId, kind: "script" });
  usual.handle({ type: "done", videoId });
  usual.handle({ type: "autopilot_paused", name: "nb", failures: 3 });
  await usual.drain();
  expect([said, soon]).toEqual([[], 3]);
  await pass(3 * HOUR);
  expect(heads()).toEqual(["nb: script waits for you"]);
  await db().update(step).set({ status: "failed" });
  await pass(2 * HOUR);
  expect(heads()).toEqual([
    "nb: script waits for you",
    "nb: a video could not be finished",
  ]);
  expect(shown.get(1)!.text).toMatch(/^Settled/);
});

test("Telegram away: it is told once when it is back; without a bot as plain text", async () => {
  await add("nb", "UTC", { byHand: false });
  online = false;
  await pass(HOUR);
  expect(sent).toEqual([]);
  online = true;
  await pass(HOUR);
  expect(sent).toHaveLength(1);
  await db().delete(postMessage);
  const plain: string[] = [];
  const tell = async (t: string) => !!plain.push(t);
  await messages({ bot: undefined, tell }).run();
  await messages({ bot: undefined, tell }).run();
  expect(plain).toEqual([
    expect.stringMatching(/^nb has no account[^]*\/autopilot$/),
  ]);
});

test("under the Stop nothing is said, and nothing twice after it", async () => {
  await add("nb", "UTC", { byHand: false });
  await messages().run();
  await db()
    .update(settings)
    .set({ stoppedAt: new Date(world.now), postingStopped: true });
  await add("sw", "UTC", { byHand: false });
  await pass(HOUR);
  expect(sent).toHaveLength(1);
  await db().update(settings).set({ stoppedAt: null, postingStopped: false });
  await pass(HOUR);
  expect(heads()).toEqual([
    "nb has no account to post to",
    "sw has no account to post to",
  ]);
});

test("a summary in the morning for who wants one, with the Stop on it", async () => {
  await add("nb", "UTC", { messages: "day" });
  at("2027-03-09T05:00:00Z");
  await pass(9 * HOUR);
  expect(heads()).toEqual(["Good morning. Your summary"]);
  expect(new Date(sent[0]!.at).getUTCHours()).toBe(8);
  const [stop] = datas(sent[0]!.card);
  await press(stop!.data);
  expect((await db().select().from(settings))[0]!.stoppedAt).not.toBeNull();
});

test("made without an account: it is said that it waits, once", async () => {
  const id = await add("nb");
  const videoId = await begun(id, {}, "done");
  await db().transaction((tx) =>
    logDecision(tx, {
      ...{ kind: "video_made", channelId: id, videoId },
      details: { title: "A film", repaired: false },
    }),
  );
  await db()
    .update(autopilotDecision)
    .set({ at: new Date(world.now) });
  await pass(3 * HOUR);
  expect(heads()).toEqual(["nb: finished"]);
});

test("the page reads: nothing is written, whatever it shows", async () => {
  const id = await add("nb", "UTC", { topic: "me" });
  await begun(id);
  const counts = async () => ({
    ...{ log: (await world.lines()).length, events: await db().$count(event) },
    ...{ told: await db().$count(postMessage), posts: await db().$count(post) },
    channel: await db().select().from(autopilotChannel),
  });
  const before = await counts();
  await day();
  expect(await counts()).toEqual(before);
});
