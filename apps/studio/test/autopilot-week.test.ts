import {
  AUTOPILOT_PRESETS,
  AutopilotMode,
  WeekPreview,
  type AutopilotForAllChange,
  type AutopilotSettings,
  type HourDecided,
  type HourSeen,
} from "@media/schema";
import { and, eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { DAY } from "../src/autopilot/plan.js";
import type { Planner } from "../src/autopilot/planner.js";
import { promise } from "../src/autopilot/promise.js";
import { AutopilotService } from "../src/autopilot/service.js";
import { previewWeek } from "../src/autopilot/week.js";
import { autopilotChannel, autopilotMark, channel } from "../src/db/schema.js";
import { ConflictError } from "../src/errors.js";
import { buildServer } from "../src/index.js";
import { hours, plannerWorld } from "./helpers/planner-world.js";

// FR-AP-6 (V14-8): the coming week for settings that do not hold yet.

const world = plannerWorld();
const { db, pool, planner, add } = world;

/**
 * Every row of every table, the queue's too, and where each sequence stands.
 * Only `pgboss.version` is left out: the queue's own timers write there when
 * they last ran, whatever anybody asks for.
 */
async function everything() {
  const { rows: tables } = await pool().query<{ name: string }>(
    `select format('%I.%I', schemaname, tablename) as name from pg_tables
     where schemaname not in ('pg_catalog', 'information_schema')
       and (schemaname, tablename) <> ('pgboss', 'version') order by 1`,
  );
  const all: Record<string, unknown> = {};
  for (const { name } of tables)
    all[name] = (
      await pool().query(
        `select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text), '[]') as rows from ${name} t`,
      )
    ).rows[0].rows;
  all.sequences = (
    await pool().query(
      "select schemaname, sequencename, last_value from pg_sequences order by 1, 2",
    )
  ).rows;
  return all;
}

const week = async (id: string, change: Partial<AutopilotSettings> = {}) =>
  previewWeek(db(), id, { change: { on: true, settings: change } }, world.now);

test("looking at the week changes nothing in the whole database", async () => {
  // One channel with a video in work, one that was never switched on.
  const on = await add("on");
  const off = await add("off");
  await db()
    .update(autopilotChannel)
    .set({ on: false })
    .where(eq(autopilotChannel.channelId, off));
  await planner().run();
  expect(await world.starts()).toHaveLength(1);
  const app = buildServer({ db: db(), planner: planner() });
  try {
    await app.ready();
    const before = await everything();
    expect(Object.keys(before).length).toBeGreaterThan(20);
    expect(before["public.autopilot_start"]).toHaveLength(1);
    for (const id of [on, off])
      for (const mode of AutopilotMode.options)
        for (const payload of [
          {},
          { change: { on: true, mode } },
          {
            change: {
              on: true,
              mode,
              settings: {
                ...AUTOPILOT_PRESETS[mode],
                ideas: [`A new idea for ${mode}`],
                reserve: 5,
                byHand: false,
              },
            },
            posting: {
              hours,
              timeZone: "Asia/Tokyo",
              before: "stop",
              noticeHours: 8,
              lateHours: 1,
            },
          },
        ]) {
          const answer = await app.inject({
            method: "POST",
            url: `/api/channels/${id}/autopilot/week`,
            payload,
          });
          expect(answer.statusCode).toBe(200);
          WeekPreview.parse(answer.json());
        }
    expect(await everything()).toEqual(before);
  } finally {
    await app.close();
  }
  expect(world.messages).toEqual([]);
});

test("the hours that are taken, and why a video waits for a yes", async () => {
  const id = await add("yes");
  await world.connect(id);
  const at = new Date(world.now + 2 * DAY);
  at.setUTCHours(12, 0, 0, 0);
  const videoId = await world.byHand(id, at);

  const show = await week(id, { before: "yes" });
  expect(show.taken).toEqual([
    {
      ...{ hour: at.toISOString(), decision: null },
      ...{ title: "Manual", videoId, left: false },
    },
  ]);
  expect(show.hours.map((h) => h.hour)).not.toContain(at.toISOString());
  const made = show.hours.filter((h) => !h.empty);
  expect(made.length).toBeGreaterThan(0);
  expect(new Set(made.map((h) => h.yesWhy))).toEqual(new Set(["always"]));
  expect(show.videos).toBe(made.length);

  const first = await week(id, { before: "stop", gentle: 3 });
  expect(first.hours.find((h) => !h.empty)).toMatchObject({
    yes: true,
    yesWhy: "first",
    tellAt: null,
  });
  const alone = await week(id, { before: "stop", gentle: 0 });
  const later = alone.hours.findLast((h) => !h.empty)!;
  expect(later).toMatchObject({ yes: false, yesWhy: null });
  expect(Date.parse(later.hour) - Date.parse(later.tellAt!)).toBeGreaterThan(0);
});

test("which hours stay empty, and why", async () => {
  const id = await add("empty", "UTC", { ideas: ["amber", "cactus"] });
  const few = await week(id, { maxPerWeek: 7 });
  expect(few.hours.filter((h) => !h.empty).map((h) => h.topic)).toEqual([
    "amber",
    "cactus",
  ]);
  expect(few.hours.at(-1)!.empty).toBe("no_topic");
  expect(few.ideas.map((i) => i.title)).toEqual(["amber", "cactus"]);

  // A word just added to the list: nothing was checked against it yet.
  const word = await week(id, { never: ["wax"], sensitive: "leave" });
  expect(word.ideas[0]).toMatchObject({
    leftOut: "sensitive",
    unsure: "It was not checked yet against “wax” on your list.",
  });
  const one = await week(id, { maxPerWeek: 1 });
  expect(one.hours.map((h) => h.empty)).toContain("weekly_maximum");
});

test("another topic for an hour the Studio filled, and an hour left empty and filled again", async () => {
  const id = await add("answers", "UTC", { maxPerWeek: 7 });
  const at = async () => (await week(id)).hours.findLast((h) => !h.empty)!;
  const slot = await at();
  expect(slot).toMatchObject({ ask: false, chosen: false });
  const other = slot.options.find((o) => o.title !== slot.topic)!;
  await planner().pick(id, {
    ...seenOf(slot),
    ...pickOf(other),
  });
  expect(await at()).toMatchObject({
    hour: slot.hour,
    topic: other.title,
    chosen: true,
    ask: false,
  });
  // The owner can think again, as long as its video has not begun.
  const back = (await at()).options.find((o) => o.title === slot.topic)!;
  await planner().pick(id, {
    ...seenOf(await at()),
    ...pickOf(back),
  });
  expect((await at()).topic).toBe(slot.topic);
  // Not from a page of before, nor what is not there any more.
  await expect(
    planner().pick(id, { ...seenOf(slot), ...pickOf(other) }),
  ).rejects.toThrow("changed since");
  const now = seenOf(await at());
  await expect(
    planner().pick(id, { ...now, title: "Never seen", topicId: null }),
  ).rejects.toThrow("no longer available");

  const { decision } = await planner().leave(id, { ...now, empty: true });
  const left = await week(id);
  expect(left.hours.map((h) => h.hour)).not.toContain(slot.hour);
  expect(left.taken).toContainEqual({
    ...{ hour: slot.hour, decision, title: null },
    ...{ videoId: null, left: true },
  });
  await planner().leave(id, { hour: slot.hour, decision, empty: false });
  expect((await week(id)).hours.map((h) => h.hour)).toContain(slot.hour);
});
const seenOf = ({ hour, decision }: HourSeen) => ({ hour, decision });
const pickOf = ({
  title,
  topicId,
}: {
  title: string;
  topicId: string | null;
}) => ({
  title,
  topicId,
});

/** An AI found this one of the channel's ideas sensitive. */
const deadly = (id: string, text: string) =>
  db()
    .update(autopilotMark)
    .set({
      mark: {
        ...{ subject: text, area: "", sensitive: "death_disaster" as const },
        ...{ asked: [], never: [], reason: "" },
      },
    })
    .where(and(eq(autopilotMark.channelId, id), eq(autopilotMark.text, text)));
const own = (title: string) => ({ title, topicId: null });

test("another topic that would not be made is refused with the reason, and nothing is kept", async () => {
  const id = await add("refused", "UTC", {
    ideas: ["amber", "cactus", "dolphin"],
    sensitive: "leave",
  });
  await world.connect(id);
  await deadly(id, "dolphin");
  const { hour, topic } = (await week(id)).hours[0]!;
  expect(topic).toBe("amber");
  const before = await everything();
  const spent = world.budget();
  spent.limits!["claude-cli"]!.week = { used: 100, reset: world.now + 6 * DAY };
  spent.limits!["codex-cli"]!.week = { used: 100, reset: world.now + 6 * DAY };
  await expect(
    planner({ budget: async () => spent }).pick(id, {
      ...{ hour, decision: null, ...own("cactus") },
    }),
  ).rejects.toThrow("This hour stays empty.");
  // A refused choice was rolled back; only the number of its line in the log is used up.
  expect({ ...(await everything()), sequences: before.sequences }).toEqual(
    before,
  );

  // How full the AIs are is not known: chosen, and no video begins yet.
  await planner({
    budget: async () => ({ ...world.budget(), limits: null }),
  }).pick(id, { hour, decision: null, ...own("dolphin") });
  expect((await week(id)).hours[0]).toMatchObject({
    ...{ topic: "dolphin", chosen: true, yes: true },
  });
});

test("you see it before it goes out: said about a topic, kept for that topic", async () => {
  const id = await add("promise", "UTC", {
    ...{ ideas: ["amber", "cactus", "dolphin"], sensitive: "ask" },
    ...{ before: "nothing", gentle: 0, byHand: false },
  });
  await world.connect(id);
  await deadly(id, "dolphin");
  const own1 = { before: "nothing", gentle: 0, byHand: false } as const;
  const first = async () => (await week(id, own1)).hours[0]!;
  const { hour } = await first();
  // How full the AIs are is not known: no video begins meanwhile.
  const waiting = planner({
    budget: async () => ({ ...world.budget(), limits: null }),
  });
  expect(await first()).toMatchObject({ topic: "amber", yes: false });
  const to = async (title: string, seeFirst?: true) =>
    waiting.pick(id, {
      ...(await world.seen(id, hour)),
      ...{ ...own(title), seeFirst },
    });

  await to("cactus", true);
  const told = await first();
  expect(told).toMatchObject({ topic: "cactus", yes: true });
  expect(told.yesWhy).toBe("promised");
  // What was chosen is one of the topics, once.
  const titles = told.options.map((o) => o.title);
  expect(new Set(titles).size).toBe(titles.length);

  // Nothing was said about this one, and nothing speaks against it.
  await to("amber");
  expect(await first()).toMatchObject({ topic: "amber", yes: false });
  // This one needs a yes of its own.
  await to("dolphin");
  expect(await first()).toMatchObject({ yes: true, yesWhy: "sensitive" });
  // Back to the one they were told about.
  await to("cactus");
  expect(await first()).toMatchObject({ yes: true, yesWhy: "promised" });
  await to("amber");
  await waiting.give(id, {
    ...(await world.seen(id, hour)),
    title: "cactus",
  });
  expect(await first()).toMatchObject({ topic: "cactus", yes: true });
});

/**
 * Every answer about an hour, by the method of the planner that takes it. The
 * type asks for a line here as soon as there is a new one.
 */
type Answers = {
  // Two hours, and a start: `autopilot-controls.test.ts`.
  [
    K in keyof Planner as K extends "run" | "move" | "startNow" ? never : K
  ]: Planner[K];
};
const ANSWERS: {
  [K in keyof Answers]: Record<
    string,
    Omit<Parameters<Answers[K]>[1], keyof HourSeen>
  >;
} = {
  pick: {
    "the first suggestion": own("amber"),
    "another one": own("cactus"),
    "yes to a sensitive one": { ...own("dolphin"), seeFirst: true },
  },
  give: {
    "an own topic": { title: "Why wax melts" },
    "the same as the first": { title: "amber" },
  },
  release: { "take the choice back": {} },
  remove: { "take it out of the plan": own("amber") },
  leave: { "leave it empty": { empty: true }, "open it": { empty: false } },
  refuse: {
    "no to the first": own("amber"),
    "no to the sensitive one": own("dolphin"),
  },
};

test("every answer about an hour against every newer one: from an old page refused, from a page of now done", async () => {
  // How full the AIs are is not known: no video begins meanwhile.
  const waiting = planner({
    budget: async () => ({ ...world.budget(), limits: null }),
  });
  const all = Object.entries(ANSWERS).flatMap(([method, them]) =>
    Object.entries(them).map(([name, its]) => ({
      name,
      does: (id: string, seen: HourSeen) =>
        (
          waiting as unknown as Record<
            string,
            (id: string, its: object) => Promise<HourDecided>
          >
        )[method]!(id, { ...seen, ...its }),
    })),
  );
  const ideas = ["amber", "cactus", "dolphin"];
  for (const old of all)
    for (const newer of all) {
      const what = `${old.name}, then ${newer.name}`;
      const id = await add("pairs", "UTC", { ideas, sensitive: "leave" });
      await deadly(id, "dolphin");
      const { hour } = (await week(id)).hours[0]!;
      const now = async () => {
        const { hours, taken } = await week(id);
        const its = [...hours, ...taken].find((h) => h.hour === hour)!;
        return { ...seenOf(its), left: "left" in its && its.left };
      };
      /** The page shows its button: every topic is there, and the hour is empty only for "open it". */
      const pageOf = async ({ name }: typeof old) => {
        const [c] = await db()
          .select()
          .from(autopilotChannel)
          .where(eq(autopilotChannel.channelId, id));
        await db()
          .update(autopilotChannel)
          .set({ changes: { ...c!.changes, ideas } })
          .where(eq(autopilotChannel.channelId, id));
        const { left, ...seen } = await now();
        if (left !== (name === "open it"))
          await waiting.leave(id, { ...seen, empty: !left });
        // There is something to take back only once the owner chose.
        if (["take the choice back", "take it out of the plan"].includes(name))
          await waiting.pick(id, { ...seenOf(await now()), ...own("amber") });
        return seenOf(await now());
      };
      const before = await pageOf(old);
      const did = await newer.does(id, await pageOf(newer));
      expect([what, (await now()).decision]).toEqual([what, did.decision]);

      const lines = await world.lines();
      await expect(old.does(id, before), what).rejects.toThrow(
        "This hour has changed since.",
      );
      expect(await world.lines()).toEqual(lines);
      const again = await old.does(id, await pageOf(old));
      expect(again.decision).toBeGreaterThan(did.decision);
      await db().delete(channel).where(eq(channel.id, id));
    }
}, 120_000);

test("an Undo takes back its own change, and nothing that was decided after it", async () => {
  const id = await add("undo");
  const pilot = new AutopilotService(db());
  const its = async () =>
    (await pilot.overview()).channels.find((c) => c.channelId === id)!;
  const off = async () =>
    (await pilot.change(id, { on: false })).decision ?? undefined;
  const back = (undoes?: number) => pilot.change(id, { on: true, undoes });
  await back(await off());
  expect((await its()).on).toBe(true);

  const first = await off();
  await pilot.change(id, { mode: "full" });
  await expect(back(first)).rejects.toThrow("was changed since");
  expect(await its()).toMatchObject({ on: false, mode: "full" });
  // On and off again somewhere else: the values are the same, the decision is not.
  await pilot.change(id, { on: true });
  await off();
  await expect(back(first)).rejects.toThrow("was changed since");
  expect((await its()).on).toBe(false);
  // Nothing was changed, so there is nothing to take back.
  expect((await pilot.change(id, { on: false })).decision).toBeNull();

  const limit = async (change: AutopilotForAllChange) =>
    (await pilot.changeForAll(change)).decision ?? undefined;
  const undoes = await limit({ weekShare: 60 });
  await limit({ dailyMax: 3 });
  await limit({ weekShare: 40 });
  await limit({ weekShare: 60 });
  await expect(limit({ weekShare: 70, undoes })).rejects.toThrow(
    "changed since",
  );
  const last = await limit({ weekShare: 50 });
  await limit({ dailyMax: 1 });
  // The other limit is no reason against it.
  await limit({ weekShare: 60, undoes: last });
  expect((await pilot.overview()).forAll).toEqual({
    ...{ weekShare: 60, dailyMax: 1 },
  });
});

test("a character that cannot be stored is refused with 422, by the preview and by every save", async () => {
  const id = await add("nul");
  const app = buildServer({ db: db(), planner: planner() });
  const { hour } = (await week(id)).hours[0]!;
  const of = `/api/channels/${id}/autopilot`;
  try {
    for (const bad of ["Why\0 so", "Why\ud800 so"]) {
      const topic = { title: bad, topicId: null };
      const at = { hour, decision: null };
      for (const [method, url, payload] of [
        ["PUT", of, { settings: { ideas: [bad] } }],
        ["PUT", of, { settings: { never: [bad] } }],
        ["POST", `${of}/week`, { change: { settings: { ideas: [bad] } } }],
        ["POST", `${of}/week`, { change: { settings: { never: [bad] } } }],
        ["POST", `${of}/pick`, { ...at, ...topic }],
        ["POST", `${of}/topic`, { ...at, title: bad }],
        ["POST", `${of}/refuse`, { ...at, ...topic }],
        ["PUT", "/api/autopilot/notes/seen", { key: bad }],
      ] as const)
        expect([
          url,
          (await app.inject({ method, url, payload })).statusCode,
        ]).toEqual([url, 422]);
    }
  } finally {
    await app.close();
  }
});

test("a promise by a question and one by a choice are the same, and the week shows both", async () => {
  const id = await add("asked", "UTC", {
    ...{ ideas: ["amber", "cactus", "dolphin"], before: "nothing" },
    ...{ gentle: 0, byHand: false },
  });
  await world.connect(id);
  const rule = { before: "nothing", gentle: 0, byHand: false } as const;
  const first = async () => (await week(id, rule)).hours[0]!;
  const { hour } = await first();
  // Asked about in Telegram or on the page, and never answered.
  const ask = {
    ...{ channelId: id, hour, decision: null },
    ...{ until: hour, sensitive: true },
    options: [{ ...own("amber"), points: null, why: "", sensitive: "Unsure." }],
  };
  expect(await promise(db(), ask)).toBe(true);
  expect(await first()).toMatchObject({
    ...{ topic: "amber", yes: true, yesWhy: "promised" },
  });
  const waiting = planner({
    budget: async () => ({ ...world.budget(), limits: null }),
  });
  const { decision } = await waiting.pick(id, {
    ...{ hour, decision: null, ...own("cactus") },
  });
  const other = await first();
  expect(other).toMatchObject({ topic: "cactus", yes: false, yesWhy: null });
  // Whoever goes back to it is told before they do.
  expect(other.options.find((o) => o.title === "amber")).toMatchObject({
    sensitive: true,
    unsure: "You were told that you see it before it goes out.",
  });
  await waiting.pick(id, { hour, decision, ...own("amber") });
  expect(await first()).toMatchObject({ topic: "amber", yesWhy: "promised" });
  // For that hour, not for the next one.
  expect((await week(id, rule)).hours[1]!.yes).toBe(false);
});

test("stopped, gone on and saved from two windows: each ends or replaces only what it saw", async () => {
  const id = await add("two");
  const pilot = new AutopilotService(db());
  const now = async () => {
    const { on, mode, settings, stoppedAt } = (
      await pilot.overview()
    ).channels.find((c) => c.channelId === id)!;
    return { from: { on, mode, settings }, stoppedAt };
  };
  const a = await now();
  await pilot.stopChannel(id, true);
  const stop = (await now()).stoppedAt!;
  // A Stop changes no setting, so a draft from before it is not old. It ends no Stop either.
  await pilot.change(id, { mode: "ask", from: a.from });
  expect(await now()).toMatchObject({
    ...{ stoppedAt: stop, from: { mode: "ask" } },
  });
  // The other window goes on, saves, and stops it again.
  await pilot.stopChannel(id, false, stop);
  await pilot.change(id, { settings: { floor: 85 }, from: (await now()).from });
  await pilot.stopChannel(id, true);
  const b = await now();
  await expect(
    pilot.change(id, { mode: "full", from: a.from }),
  ).rejects.toThrow("was changed since");
  await expect(pilot.stopChannel(id, false, stop)).rejects.toThrow(
    "stopped again since",
  );
  expect(await now()).toEqual(b);

  // All at the same moment: one after the other, and only refusals.
  for (let i = 0; i < 5; i++) {
    const { from, stoppedAt } = await now();
    const all = await Promise.allSettled([
      pilot.change(id, { mode: "full", from }),
      pilot.stopChannel(id, false, stoppedAt ?? stop),
      pilot.change(id, { mode: "ask", from }),
      pilot.stopChannel(id, true),
      pilot.goOn(id),
      pilot.stop(true),
    ]);
    const refused = all.flatMap((r) =>
      r.status === "rejected" ? [r.reason as unknown] : [],
    );
    for (const e of refused) expect(e).toBeInstanceOf(ConflictError);
    expect((await now()).from.mode).not.toBe("show");
  }
});

test("no GET of the Autopilot writes anything, also with a sensitive question open", async () => {
  const id = await add("reads", "UTC", { sensitive: "ask", ideas: ["amber"] });
  await world.connect(id);
  await deadly(id, "amber");
  const app = buildServer({ db: db(), planner: planner() });
  const get = async (url: string) => {
    const r = await app.inject({ method: "GET", url });
    expect([url, r.statusCode]).toEqual([url, 200]);
    return r.json();
  };
  try {
    await app.ready();
    const before = await everything();
    for (const url of ["/api/autopilot/day", "/api/autopilot/count"])
      expect((await get(url)).asks).toEqual([
        expect.objectContaining({ channelId: id, sensitive: true }),
      ]);
    for (const url of [
      "/api/autopilot",
      "/api/autopilot/waiting",
      "/api/autopilot/log",
      "/api/posting",
    ])
      await get(url);
    expect(await everything()).toEqual(before);
  } finally {
    await app.close();
  }
});
