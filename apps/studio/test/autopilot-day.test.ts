import { randomUUID } from "node:crypto";
import { AutopilotDay, type HourLeft, PLATFORM_LABELS } from "@media/schema";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";
import { logDecision } from "../src/autopilot/log.js";
import { autopilotDay } from "../src/autopilot/day.js";
import { DayView } from "../src/autopilot/day-view.js";
import { promise } from "../src/autopilot/promise.js";
import { AutopilotService } from "../src/autopilot/service.js";
import {
  account,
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
import { PostingService } from "../src/posting/service.js";
import { changes, ideas, plannerWorld } from "./helpers/planner-world.js";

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
const seen = (key: string, until?: string) =>
  noteSeen(db(), { key, until }, { now: world.now, budget: world.budget() });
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

    // The owner took it out of their list on the page: every button is old.
    const { hour } = asks[0]!;
    await planner().refuse(id, {
      ...(await world.seen(id, hour)),
      ...{ title: ideas[1]!, topicId: null },
    });
    for (const [i, why] of [
      [1, "This topic is not offered any more"],
      [2, "This hour has changed since"],
      [3, "This hour has changed since"],
    ] as const)
      expect(await press(buttons[i]!.data)).toEqual({
        text: `${why}. Nothing was done.`,
        alert: true,
      });
    expect(shown.get(1)!.text).not.toContain(ideas[1]);
    expect(shown.get(1)!.text).toContain(ideas[3]);
    expect(await press(datas(shown.get(1)!)[1]!.data)).toEqual({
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

  test("an old answer in Telegram does not end what was decided on the page since", async () => {
    const id = await add("nb", "UTC", { ideas: [], gentle: 0 });
    const title = "The rescue of 1939";
    const topicId = await found(id, title, 90, "death");
    await messages().run();
    const [, no] = datas(sent[0]!.card);
    expect(no!.text).toBe("Leave it out");
    const waiting = planner({
      budget: async () => ({ ...world.budget(), limits: null }),
    });
    await waiting.pick(id, {
      ...{ hour: TUESDAY, decision: null, title, topicId, seeFirst: true },
    });
    const lines = await world.lines();
    expect(await press(no!.data)).toMatchObject({ alert: true });
    expect(await world.lines()).toEqual(lines);
    const [topic] = await db().select().from(trendTopic);
    expect(topic!.status).toBe("new");

    // Read before the choice was there, and carried out after it.
    const other = await add("sw", "UTC", { topic: "me" });
    await messages().run();
    const none = datas(sent.at(-1)!.card).at(-1)!;
    const late = messages({
      planner: {
        leave: async (id: string, left: HourLeft) => {
          await waiting.pick(other, {
            ...(await world.seen(other, TUESDAY)),
            ...{ title: ideas[0]!, topicId: null },
          });
          return waiting.leave(id, left);
        },
      },
    });
    await late.press({ id: "x", data: none.data, messageId: sent.length });
    expect(notes.at(-1)!.text).toMatch(/^This hour has changed since/);
    const its = (await day()).coming.find(
      (c) => c.channelId === other && c.hour === TUESDAY,
    );
    expect(its).toMatchObject({ title: ideas[0] });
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
    await planner().leave(id, { ...(await world.seen(id, hour)), empty: true });
    await planner().leave(id, {
      ...(await world.seen(id, hour)),
      empty: false,
    });
    expect(await its()).toMatchObject({ is: "ask" });
    await expect(
      planner().leave(id, { ...(await world.seen(id, hour)), empty: false }),
    ).rejects.toThrow(/changed/);
    await planner().leave(id, { ...(await world.seen(id, hour)), empty: true });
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
      const now = (await day()).notes.find((n) => n.key === its[0]!.key)!;
      await seen(now.key, now.until);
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
    await planner().pick(id, {
      ...(await world.seen(id, hour)),
      title: "A hacked hospital",
      topicId,
    });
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
      planner().give(id, {
        ...(await world.seen(id, hour)),
        title: "politics today",
      }),
    ).rejects.toThrow("“politics” is on your");
    await planner().give(id, {
      ...(await world.seen(id, hour)),
      title: "Why the sky is dark",
    });
    const { coming } = await day();
    expect(coming.find((c) => c.hour === hour)!.title).toBe(
      "Why the sky is dark",
    );
    await expect(
      planner().give(id, {
        ...{ hour: "2027-03-08T11:00:00.000Z", decision: null },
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

// The review of the first version (#418): each of these failed before.

const TUESDAY = "2027-03-09T12:00:00.000Z";
const setOf = (channelId: string, over: object) =>
  db()
    .update(autopilotChannel)
    .set({ changes: { ...changes, ideas: [], ...over } })
    .where(eq(autopilotChannel.channelId, channelId));

describe("a topic the owner chose that is gone", () => {
  /** Only one that is asked about can be picked. */
  const askingFirst = async (next: "none" | "death") => {
    const id = await add("nb", "UTC", { ideas: [], gentle: 0, topic: "me" });
    const topicId = await found(id, "Why old books smell", 90);
    await found(id, "A quiet walk", 80, next);
    await planner().pick(id, {
      ...(await world.seen(id, TUESDAY)),
      ...{ title: "Why old books smell", topicId },
    });
    await db()
      .update(trendTopic)
      .set({ status: "dismissed" })
      .where(eq(trendTopic.id, topicId));
    await setOf(id, { gentle: 0 });
    return id;
  };
  test("it says so, and calls a harmless one not sensitive", async () => {
    await askingFirst("none");
    const [ask] = (await day()).asks;
    expect(ask).toMatchObject({
      sensitive: false,
      gone: { title: "Why old books smell" },
    });
    await messages().run();
    const { text } = sent[0]!.card;
    expect(text).toContain("nb: pick another topic for tomorrow");
    expect(text).toContain(
      "Your topic “Why old books smell” cannot be made any more.",
    );
    expect(text).not.toMatch(/sensitive|see it before/i);
  });

  test("a sensitive one in its place is asked about as sensitive", async () => {
    await askingFirst("death");
    expect((await day()).asks[0]).toMatchObject({ sensitive: true });
    await messages().run();
    expect(sent[0]!.card.text).toMatch(/cannot be made any more[^]*you see it/);
  });
});

test("who was told that they see it first does, whatever changes since", async () => {
  const id = await add("nb", "UTC", {
    ...{ ideas: [], gentle: 0, before: "nothing", never: ["books"] },
  });
  // Nobody asked an AI about the owner's list yet: it is not certain.
  await found(id, "Why old paper smells", 90);
  await messages().run();
  expect(sent[0]!.card.text).toContain("you see it before it goes out");
  // The list is empty again: now nothing speaks against it.
  await setOf(id, { gentle: 0, before: "nothing" });
  expect((await day()).asks).toEqual([]);
  await setOf(id, { gentle: 0, before: "nothing", never: ["books"] });
  await messages().run();
  await press(datas(sent.at(-1)!.card)[0]!.data, sent.length);
  await setOf(id, { gentle: 0, before: "nothing" });
  expect((await day()).coming.find((c) => c.hour === TUESDAY)!.is).toBe(
    "needs_yes",
  );
  at("2027-03-08T21:00:00Z");
  await planner().run();
  expect((await world.starts())[0]).toMatchObject({
    sensitive: true,
  });
});

describe("a question that was closed and is open again", () => {
  const stopChannel = (id: string, on: boolean) =>
    new AutopilotService(db()).stopChannel(id, on);
  const cases: Record<
    string,
    [
      close: (id: string) => Promise<unknown>,
      open: (id: string) => Promise<unknown>,
    ]
  > = {
    "the channel is stopped and goes on": [
      (id) => stopChannel(id, true),
      (id) => stopChannel(id, false),
    ],
    "a pause ends": [
      (id) =>
        db()
          .update(autopilotChannel)
          .set({ pausedAt: new Date(world.now) })
          .where(eq(autopilotChannel.channelId, id)),
      (id) =>
        db()
          .update(autopilotChannel)
          .set({ pausedAt: null })
          .where(eq(autopilotChannel.channelId, id)),
    ],
    "it was left empty, and that is undone": [
      async (id) =>
        planner().leave(id, {
          ...(await world.seen(id, TUESDAY)),
          empty: true,
        }),
      async (id) =>
        planner().leave(id, {
          ...(await world.seen(id, TUESDAY)),
          empty: false,
        }),
    ],
    "the only topic is refused, and another one is found": [
      async (id) =>
        planner().refuse(id, {
          ...(await world.seen(id, TUESDAY)),
          title: ideas[0]!,
          topicId: null,
        }),
      (id) => found(id, "Something better", 95),
    ],
  };
  test.each(Object.entries(cases))(
    "%s: asked again",
    async (_, [close, open]) => {
      const id = await add("nb", "UTC", {
        topic: "me",
        ideas: ideas.slice(0, 1),
      });
      await messages().run();
      expect(heads()).toEqual(["nb: pick the topic for tomorrow"]);
      await close(id);
      await messages().run();
      expect(shown.get(1)!.buttons).toEqual([]);
      const before = sent.length;
      await open(id);
      await pass(HOUR);
      expect(heads().slice(before)).toEqual([
        "nb: pick the topic for tomorrow",
      ]);
      expect(datas(sent.at(-1)!.card).length).toBeGreaterThan(1);
    },
  );
});

describe("the AIs' limits", () => {
  const reset = Date.parse("2027-03-08T13:00:00Z");
  const usedUp = (
    until: number,
    window: "fiveHours" | "week" = "fiveHours",
  ) => {
    const budget = world.budget();
    for (const agent of ["claude-cli", "codex-cli"] as const)
      budget.limits![agent]![window] = { used: 100, reset: until };
    return budget;
  };
  const with_ = (budget: ReturnType<typeof usedUp>) =>
    messages({ budget: async () => budget }).run();
  const notesWith = async (budget: ReturnType<typeof usedUp>) =>
    (await autopilotDay(db(), { now: world.now, budget })).notes;

  test("one window is one message, however often the readings go away; the next one is new", async () => {
    await add("nb", "UTC", { make: "now" });
    at("2027-03-08T08:00:00Z");
    await with_(usedUp(reset));
    const [its] = await notesWith(usedUp(reset));
    await noteSeen(
      db(),
      { key: its!.key, until: its!.until },
      {
        ...{ now: world.now, budget: usedUp(reset) },
      },
    );
    // At 13:01 the word is more than five hours old, and the window is the same.
    for (const time of ["09:00", "11:30", "12:55", "13:01"]) {
      at(`2027-03-08T${time}:00Z`);
      await with_({ ...world.budget(), limits: null });
      // Two readings name the same reset some minutes apart.
      await with_(usedUp(reset + 2 * MIN));
      expect(await notesWith(usedUp(reset + 2 * MIN))).toEqual([]);
    }
    expect(sent).toHaveLength(1);
    // The same window as at 08:00 is over: this is another one.
    at("2027-03-08T14:05:00Z");
    expect(await notesWith(usedUp(reset + 5 * HOUR))).toHaveLength(1);
    await with_(usedUp(reset + 5 * HOUR));
    expect(sent).toHaveLength(2);
  });

  test("two windows within five hours of each other are two matters", async () => {
    await add("nb", "UTC", { make: "now" });
    at("2027-03-08T12:00:00Z");
    await with_(usedUp(reset));
    at("2027-03-08T13:05:00Z");
    await with_(world.budget());
    at("2027-03-08T14:05:00Z");
    await with_(usedUp(reset + 5 * HOUR));
    expect(sent).toHaveLength(2);
  });

  test("“OK” is for the window the owner saw, and for no other", async () => {
    await add("nb", "UTC", { make: "now" });
    at("2027-03-08T12:00:00Z");
    await with_(usedUp(reset));
    const [old] = await notesWith(usedUp(reset));
    // The next one is used up, too, and no pass was made since.
    at("2027-03-08T13:20:00Z");
    const next = usedUp(reset + 5 * HOUR);
    const ok = (until?: string) =>
      noteSeen(
        db(),
        { key: old!.key, until },
        { now: world.now, budget: next },
      );
    await expect(ok(old!.until)).rejects.toThrow("changed since");
    expect(await notesWith(next)).toHaveLength(1);
    await ok((await notesWith(next))[0]!.until);
    expect(await notesWith(next)).toEqual([]);
    await with_(next);
    await with_(next);
    expect(sent).toHaveLength(1);
    expect(shown.get(1)!.text).toMatch(/^Settled/);
  });

  test("a window that rolls on is one matter, also five hours after the first word", async () => {
    await add("nb", "UTC", { make: "now" });
    at("2027-03-08T08:00:00Z");
    for (
      const end = world.now + 6 * HOUR;
      world.now < end;
      world.now += 30 * MIN
    )
      await with_(usedUp(world.now + HOUR));
    await with_({ ...world.budget(), limits: null });
    world.now += 5 * MIN;
    await with_(usedUp(world.now + HOUR));
    expect(sent).toHaveLength(1);
  });

  test("the weekly share is told once in a week of the AI", async () => {
    await add("nb", "UTC", { make: "now" });
    const end = Date.parse("2027-03-14T03:00:00Z");
    for (const day of ["08", "10", "12", "13"]) {
      at(`2027-03-${day}T09:30:00Z`);
      await with_(usedUp(end, "week"));
      await with_({ ...world.budget(), limits: null });
    }
    const week = () =>
      heads().filter((h) => h === "Your weekly share of the AI is used");
    expect(week()).toHaveLength(1);
    at("2027-03-14T09:30:00Z");
    await with_(usedUp(end + 7 * 24 * HOUR, "week"));
    expect(week()).toHaveLength(2);
  });
});

test("an account: the same sign-in is told once, a new one that ends again", async () => {
  const id = await add("nb", "UTC", { byHand: false });
  await world.connect(id);
  const set = (its: Partial<typeof account.$inferInsert>) =>
    db().update(account).set(its).where(eq(account.channelId, id));
  await set({ state: "sign_in" });
  await messages().run();
  await seen((await day()).notes[0]!.key);
  at("2027-03-10T09:30:00Z");
  // It answers for five minutes, without a new sign-in.
  await set({ state: "connected" });
  await messages().run();
  world.now += 5 * MIN;
  await set({ state: "sign_in" });
  await messages().run();
  expect(sent).toHaveLength(1);
  expect((await day()).notes.filter((n) => n.kind === "account")).toEqual([]);
  await set({ connectedAt: new Date(world.now), state: "connected" });
  await messages().run();
  await set({ state: "sign_in" });
  await messages().run();
  expect(sent).toHaveLength(2);
});

test("the Stop in Telegram names what could not be taken back, with the way to it", async () => {
  await add("nb", "UTC", { messages: "day" });
  at("2027-03-09T08:30:00Z");
  await messages().run();
  const [stop] = datas(sent[0]!.card);
  const left = [
    {
      videoId: randomUUID(),
      title: "A film",
      platform: "tiktok",
      link: "https://a.invalid/x",
    },
    {
      videoId: randomUUID(),
      title: "Another",
      platform: "youtube_shorts",
      link: null,
    },
  ];
  const service = {
    stop: async (on: boolean) => {
      const now = await new AutopilotService(db()).stop(on);
      return { ...now, stop: { ...now.stop, left } } as typeof now;
    },
  };
  await messages({ service }).press({
    id: "x",
    data: stop!.data,
    messageId: 1,
  });
  expect(notes.at(-1)!.text).toContain("2 posts could not be taken back yet");
  expect(notes.at(-1)!.text.length).toBeLessThanOrEqual(200);
  const card = shown.get(1)!;
  expect(card.text).toContain("“A film” on TikTok");
  expect(card.text).toContain(`“Another” on ${PLATFORM_LABELS.youtube_shorts}`);
  expect(JSON.stringify(card.buttons)).toContain("https://a.invalid/x");
  // The platforms were not asked to the end: it is stopped all the same.
  const cut = {
    stop: async (on: boolean) => {
      await new AutopilotService(db()).stop(on);
      throw new Error("cut");
    },
  };
  await messages({ service: cut }).press({
    id: "x",
    data: stop!.data,
    messageId: 1,
  });
  expect(notes.at(-1)!.text).toMatch(
    /^Everything is stopped\. It is not known/,
  );
});

describe("an answer that would not be carried out is refused, with the reason", () => {
  test("“Make it” for a repeat below the points", async () => {
    const id = await add("nb", "UTC", { ideas: [], variety: true, floor: 70 });
    await db()
      .insert(video)
      .values({
        ...{ channelId: id, status: "done", title: "The secret life of moss" },
        topic: { type: "text", text: "The secret life of moss" },
        createdAt: new Date(world.now - 24 * HOUR),
      });
    const title = "The secret life of moss walls";
    const topicId = await found(id, title, 60);
    await expect(
      planner().pick(id, {
        ...(await world.seen(id, TUESDAY)),
        title,
        topicId,
      }),
    ).rejects.toThrow(/had a video not long ago|“The secret life of moss”/);
    expect(
      (await world.lines()).filter((d) => d.kind === "topic_chosen"),
    ).toEqual([]);
  });

  test("an own topic when the list of ideas is full: none is thrown away", async () => {
    const full = Array.from({ length: 50 }, (_, i) => `idea ${i}`);
    const id = await add("nb", "UTC", { ideas: full });
    await expect(
      planner().give(id, {
        ...(await world.seen(id, TUESDAY)),
        title: "One more",
      }),
    ).rejects.toThrow("Your list has 50 ideas");
    const [row] = await db().select().from(autopilotChannel);
    expect(row!.changes).toMatchObject({ ideas: full });
    // One that is on it already only goes first.
    await planner().give(id, {
      ...(await world.seen(id, TUESDAY)),
      title: "idea 49",
    });
  });
});

test("the morning summary comes to each time zone, once a day", async () => {
  await add("Tokyo", "Asia/Tokyo", { messages: "day" });
  await add("Paris", "Europe/Paris", { messages: "day" });
  await add("Nice", "Europe/Paris", { messages: "day" });
  at("2027-03-08T21:00:00Z");
  await pass(24 * HOUR);
  const summaries = sent
    .filter((s) => s.card.text.startsWith("Good morning"))
    .map((s) => s.card.text.split("\n")[1]);
  expect(summaries).toEqual(["Tokyo", "Nice, Paris"]);
});

test("an absence is news for a day, and one OK closes it on both pages", async () => {
  await add("nb");
  const away = async (from: string, to: string) => {
    await db().delete(postingRun);
    await db()
      .insert(postingRun)
      .values({
        ...{ id: 1, seenAt: new Date(world.now) },
        ...{ awayFrom: new Date(from), awayTo: new Date(to) },
      } as never);
  };
  await away("2027-01-02T01:00:00Z", "2027-01-02T07:00:00Z");
  expect((await day()).notes).toEqual([]);
  await messages().run();
  expect(sent).toEqual([]);
  await away("2027-03-08T01:00:00Z", "2027-03-08T07:00:00Z");
  await seen((await day()).notes[0]!.key);
  expect((await day()).notes).toEqual([]);
  expect((await db().select().from(postingRun))[0]!.awayFrom).toBeNull();
});

test("only a note that is there can be marked as seen", async () => {
  const id = await add("nb");
  for (const key of [`${randomUUID()}/paused`, `${id}/account`, "x"])
    await expect(seen(key)).rejects.toThrow("gone already");
  expect(await db().$count(postMessage)).toBe(0);
});

test("two processes of the Studio at once ask once", async () => {
  await add("nb", "UTC", { topic: "me" });
  await add("sw", "UTC", { byHand: false });
  // Telegram takes a moment: the other one is in the middle of it.
  const slow: Bot = {
    ...bot,
    send: async (card) => {
      await new Promise((r) => setTimeout(r, 50));
      return bot.send(card);
    },
  };
  // The row of the first is there, and not sent yet: the second would send it too.
  const first = messages({ bot: slow }).run();
  await new Promise((r) => setTimeout(r, 60));
  await Promise.all([first, messages({ bot: slow }).run()]);
  expect(sent).toHaveLength(2);
  expect(new Set(heads()).size).toBe(2);
});

test("posting that was stopped alone goes on: what missed its hour meanwhile is asked about", async () => {
  await new PostingService(db()).stop(true);
  expect((await db().select().from(settings))[0]!.wentOnAt).toBeNull();
  await new PostingService(db()).stop(false);
  expect((await db().select().from(settings))[0]!.wentOnAt).not.toBeNull();
});

// The second review.

describe("“you see it before it goes out” holds once it was said", () => {
  const rule = {
    ideas: [],
    gentle: 0,
    before: "nothing" as const,
    byHand: false,
  };
  /** The topic was asked about, and what made it sensitive is gone, unanswered. */
  const begin = async () => {
    const id = await add("nb", "UTC", { ...rule, never: ["books"] });
    await world.connect(id);
    await found(id, "Why old paper smells", 90);
    return id;
  };
  const after = async (id: string) => {
    await setOf(id, { ...rule, never: [] });
    expect((await day()).coming.find((c) => c.hour === TUESDAY)!.is).toBe(
      "needs_yes",
    );
    at("2027-03-08T21:00:00Z");
    await planner().run();
    expect((await world.starts())[0]).toMatchObject({ sensitive: true });
  };

  test("in Telegram, without an answer", async () => {
    const id = await begin();
    await messages().run();
    await messages().run();
    expect(sent[0]!.card.text).toContain("you see it before it goes out");
    expect(
      (await world.lines()).filter((d) => d.kind === "topic_asked"),
    ).toHaveLength(1);
    await setOf(id, { ...rule, never: [] });
    await messages().run();
    expect(shown.get(1)!.text).toContain("you still see it before it goes out");
    await after(id);
  });

  test("on the page and in the Inbox", async () => {
    const id = await begin();
    const view = new DayView(
      db(),
      async () => world.budget(),
      () => world.now,
    );
    // A read writes nothing, and says nothing that is not written down.
    const [ask] = (await view.count()).asks;
    expect(ask).toMatchObject({ sensitive: true });
    expect(ask).not.toHaveProperty("promised");
    expect((await view.page()).asks[0]).not.toHaveProperty("promised");
    const asked = async () =>
      (await world.lines()).filter((d) => d.kind === "topic_asked").length;
    expect(await asked()).toBe(0);
    // The pass of the next minute, and that of the one after it.
    await view.promise();
    await view.promise();
    expect(await asked()).toBe(1);
    expect((await view.count()).asks[0]).toMatchObject({ promised: true });
    await after(id);
  });

  test("a yes on the page before it was written down writes it", async () => {
    const id = await begin();
    const { title, topicId } = (await day()).asks[0]!.options[0]!;
    // Nothing speaks against it any more, so the question is gone and it is made by itself.
    await setOf(id, { ...rule, never: [] });
    expect((await day()).asks).toEqual([]);
    await planner().pick(id, {
      ...(await world.seen(id, TUESDAY)),
      ...{ title, topicId, seeFirst: true },
    });
    await after(id);
  });

  test("not said of a video that has begun meanwhile", async () => {
    const id = await begin();
    const [ask] = (await day()).asks;
    await begun(id);
    expect(await promise(db(), ask!)).toBe(false);
    expect(await promise(db(), { ...ask!, channelId: randomUUID() })).toBe(
      false,
    );
    expect(
      (await world.lines()).filter((d) => d.kind === "topic_asked"),
    ).toEqual([]);
  });

  test("nothing said, nothing held", async () => {
    const id = await begin();
    await setOf(id, { ...rule, never: [] });
    at("2027-03-08T21:00:00Z");
    await planner().run();
    expect((await world.starts())[0]).toMatchObject({ sensitive: false });
  });
});

describe("the Stop in Telegram says what is true when it is done", () => {
  const press_ = async (stop: (on: boolean) => Promise<unknown>) => {
    await add("nb", "UTC", { messages: "day" });
    at("2027-03-09T08:30:00Z");
    await messages().run();
    const [button] = datas(sent[0]!.card);
    await messages({ service: { stop } }).press({
      ...{ id: "x", data: button!.data, messageId: 1 },
    });
    expect(notes.at(-1)!.text.length).toBeLessThanOrEqual(200);
    // It can be pressed again.
    expect(datas(shown.get(1)!)).toHaveLength(1);
    return notes.at(-1)!.text;
  };
  test("it went on in the Studio while the posts were taken back", async () => {
    const real = new AutopilotService(db());
    const says = await press_(async (on) => {
      await real.stop(on);
      return real.stop(false);
    });
    expect(says).toMatch(/^It is not stopped now/);
  });
  test("it could not be stopped", async () => {
    const says = await press_(async () => {
      throw new Error("away");
    });
    expect(says).toMatch(/^It is not stopped: something went wrong/);
  });
});

test("what never arrived in Telegram holds nothing back", async () => {
  const id = await add("nb", "UTC", { byHand: false });
  await world.connect(id);
  const set = (state: "connected" | "sign_in") =>
    db().update(account).set({ state }).where(eq(account.channelId, id));
  online = false;
  for (const state of ["sign_in", "connected", "sign_in"] as const) {
    await set(state);
    await messages().run();
    world.now += 5 * MIN;
  }
  expect((await day()).notes).toHaveLength(1);
  online = true;
  await pass(HOUR);
  expect(heads()).toEqual(["nb has no account to post to"]);
  // Now it did, and a flicker is no news.
  await set("connected");
  await messages().run();
  await set("sign_in");
  await pass(HOUR);
  expect(sent).toHaveLength(1);
});

test("the night begins while messages are sent: the rest waits for the morning", async () => {
  await add("nb", "UTC", { byHand: false });
  await add("sw", "UTC", { byHand: false });
  at("2027-03-08T21:59:59Z");
  const slow: Bot = {
    ...bot,
    send: async (card) => {
      const its = await bot.send(card);
      world.now += 2000;
      return its;
    },
  };
  await messages({ bot: slow }).run();
  expect(sent).toHaveLength(1);
  at("2027-03-09T07:00:00Z");
  await messages({ bot: slow }).run();
  expect(sent).toHaveLength(2);
});

test("“Go on” for a channel or a pause ends the one the owner saw", async () => {
  const id = await add("nb");
  const pilot = new AutopilotService(db());
  const its = async () =>
    (await pilot.overview()).channels.find((c) => c.channelId === id)!;
  await pilot.stopChannel(id, true);
  const first = (await its()).stoppedAt!;
  await pilot.stopChannel(id, false, first);
  expect((await its()).stoppedAt).toBeNull();
  await pilot.stopChannel(id, true);
  await expect(pilot.stopChannel(id, false, first)).rejects.toThrow(
    "stopped again since",
  );
  await pilot.stopChannel(id, false, (await its()).stoppedAt!);

  const pause = (at: number) =>
    db()
      .update(autopilotChannel)
      .set({ pausedAt: new Date(at) })
      .where(eq(autopilotChannel.channelId, id));
  await pause(world.now);
  const old = (await its()).pausedAt!;
  await pause(world.now + HOUR);
  await expect(pilot.goOn(id, old)).rejects.toThrow("paused again since");
  await pilot.goOn(id, (await its()).pausedAt!);
  expect((await its()).pausedAt).toBeNull();
});

test("a question that becomes one about a sensitive topic promises, too", async () => {
  const rule = { gentle: 0, before: "nothing" as const, byHand: false };
  const id = await add("nb", "UTC", { ...rule, ideas: [], topic: "me" });
  await world.connect(id);
  const title = "Why old paper smells";
  await found(id, title, 90);
  await messages().run();
  await setOf(id, { ...rule, never: ["books"] });
  await messages().run();
  expect(shown.get(1)!.text).toContain("you see it before it goes out");
  await setOf(id, rule);
  at("2027-03-08T21:00:00Z");
  await planner().run();
  expect((await world.starts())[0]).toMatchObject({ sensitive: true });
});

test("the night begins while a message is written down: it waits for the morning", async () => {
  await add("nb", "UTC", { byHand: false });
  at("2027-03-08T21:59:59Z");
  const late = messages();
  const its = late as unknown as {
    open: (need: unknown) => Promise<string | undefined>;
  };
  const open = its.open.bind(late);
  its.open = async (need) => {
    const id = await open(need);
    at("2027-03-08T22:00:00Z");
    return id;
  };
  await late.run();
  expect(await db().$count(postMessage)).toBe(1);
  expect(sent).toEqual([]);
  at("2027-03-09T07:00:00Z");
  await messages().run();
  expect(sent).toHaveLength(1);
});

test("“OK” on a used-up AI from a page before the update marks nothing", async () => {
  await add("nb", "UTC", { make: "now" });
  world.used = 100;
  const its = (await day()).notes.find((n) => n.kind === "limits")!;
  expect(its.until).toBeTruthy();
  await expect(seen(its.key)).rejects.toThrow("Load the page again");
  expect((await day()).notes).toContainEqual(its);
  await seen(its.key, its.until);
  expect((await day()).notes).not.toContainEqual(its);
});
