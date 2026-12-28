import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import {
  AUTOPILOT_GUARDRAILS,
  AutopilotOverview,
  autopilotSettings,
  DecisionPage,
} from "@media/schema";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { logDecision } from "../src/autopilot/log.js";
import {
  autopilotForAll,
  autopilots,
  lockAutopilot,
  lockAutopilotForAll,
  stateIn,
} from "../src/autopilot/settings.js";
import { runMigrations } from "../src/db/migrate.js";
import {
  autopilot,
  autopilotChannel,
  autopilotDecision,
  channel,
  channelPosting,
  settings,
  trendScan,
  trendTopic,
  video,
} from "../src/db/schema.js";
import { buildServer, type Db } from "../src/index.js";
import { deleteChannel } from "./helpers/channels.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import { migrationsUpTo, oldVideos } from "./helpers/migrations.js";

// V14-1 (#396, PRD FR-AP-1 to FR-AP-4): the stored settings of the Autopilot and its log.

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let app: FastifyInstance;
let channelId: string;
const db = () => fresh.database.db;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  app = buildServer({ db: db() });
}, 60_000);
afterAll(async () => {
  await app?.close();
  await fresh?.drop();
});
beforeEach(async () => {
  await db().delete(video);
  await db().delete(channel);
  await db().delete(autopilotDecision);
  await db().delete(autopilot);
  channelId = await newChannel();
});

async function newChannel(slug = "dev-shorts", over = {}) {
  const [c] = await db()
    .insert(channel)
    .values({ ...channelInput(slug), name: slug, ...over })
    .returning();
  return c!.id;
}
const newVideo = async (title = "One") =>
  (
    await db()
      .insert(video)
      .values({ channelId, title, topic: { type: "text", text: title } })
      .returning()
  )[0]!.id;

const put = (url: string, payload: object) =>
  app.inject({ method: "PUT", url, payload });
const change = (payload: object, id = channelId) =>
  put(`/api/channels/${id}/autopilot`, payload);
const overview = async () =>
  AutopilotOverview.parse(
    (await app.inject({ method: "GET", url: "/api/autopilot" })).json(),
  );
const its = async (id = channelId) =>
  (await overview()).channels.find((c) => c.channelId === id)!;
const log = async (query = "") =>
  DecisionPage.parse(
    (
      await app.inject({ method: "GET", url: `/api/autopilot/log${query}` })
    ).json(),
  );

/** Every row of every table but the Autopilot's own. */
async function everythingElse(from: Db) {
  const { rows } = await from.execute<{ name: string }>(
    sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_name not like 'autopilot%' order by 1`,
  );
  const all: Record<string, unknown[]> = {};
  for (const { name } of rows)
    all[name] = (
      await from.execute(
        sql`select t::text from ${sql.identifier(name)} t order by 1`,
      )
    ).rows;
  return all;
}

describe("every channel starts switched off", () => {
  test("those from before the migration, and nothing else changes", async () => {
    const old = await freshDatabase();
    const tmp = migrationsUpTo(36);
    // Only the migration this is about: 0039 adds columns elsewhere.
    const its = migrationsUpTo(37);
    try {
      await runMigrations(old.database, tmp);
      const [c] = await old.database.db
        .insert(channel)
        .values(channelInput())
        .returning();
      // As the Studio of then wrote them: the tables have more columns now.
      await old.database.db.execute(
        sql`insert into channel_posting (channel_id, before) values (${c!.id}, 'nothing')`,
      );
      await oldVideos(old.database.db, {
        channelId: c!.id,
        title: "One",
        topic: { type: "text", text: "One" },
        modes: { script: "auto" },
      });
      await old.database.db.execute(
        sql`update settings set global_auto = true, posting_stopped = true`,
      );
      const before = await everythingElse(old.database.db);
      expect(before["video"]).toHaveLength(1);

      await runMigrations(old.database, its);
      expect(await everythingElse(old.database.db)).toEqual(before);
      // V14-2: no Stop that nobody pressed; posting stopped on its own stays so.
      await runMigrations(old.database);
      expect(await old.database.db.select().from(settings)).toMatchObject([
        {
          // V14-8: its switch is gone, and what it did is on the videos.
          globalAuto: false,
          postingStopped: true,
          stoppedAt: null,
          postingStoppedAlone: false,
        },
      ]);
      expect(await old.database.db.select().from(channelPosting)).toMatchObject(
        [{ before: "nothing", paused: false, stoppedAt: null }],
      );
      expect(await old.database.db.select().from(autopilotChannel)).toEqual([]);
      const state = stateIn(await autopilots(old.database.db), c!.id);
      expect(state).toEqual({ on: false, mode: "show", changes: {} });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
      rmSync(its, { recursive: true, force: true });
      await old.drop();
    }
  });

  test("a new one too, and the numbers for all channels are the plan's", async () => {
    expect(await overview()).toEqual({
      forAll: { dailyMax: 2, weekShare: 70 },
      stop: { at: null, held: 0, left: [] },
      today: {
        day: new Date().toISOString().slice(0, 10),
        timeZone: "UTC",
        started: 0,
        byHand: 0,
      },
      channels: [
        {
          channelId,
          on: false,
          mode: "show",
          settings: autopilotSettings({ mode: "show", changes: {} }),
          changed: [],
          stoppedAt: null,
          pausedAt: null,
          failures: 0,
        },
      ],
    });
    // The database says the same of a row without values.
    await db().insert(autopilotChannel).values({ channelId });
    await db().insert(autopilot).values({});
    expect(await its()).toMatchObject({ on: false, mode: "show", changed: [] });
    expect(await autopilotForAll(db())).toEqual({ dailyMax: 2, weekShare: 70 });
  });

  test("switched on, it changes nothing outside its own tables", async () => {
    await newVideo();
    const before = await everythingElse(db());
    expect((await change({ on: true, mode: "full" })).statusCode).toBe(200);
    expect((await its()).on).toBe(true);
    expect(await everythingElse(db())).toEqual(before);
  });
});

describe("changing the settings", () => {
  test("changes are kept, marked, and gone with the mode sent again", async () => {
    await change({
      on: true,
      mode: "full",
      settings: { before: "yes", floor: 80 },
    });
    expect(await its()).toMatchObject({
      on: true,
      mode: "full",
      settings: { before: "yes", floor: 80, check: "leave" },
      changed: ["before"],
    });
    const back = AutopilotOverview.parse(
      (await change({ mode: "full" })).json(),
    );
    expect(back.channels[0]).toMatchObject({
      settings: { before: "stop", floor: 80 },
      changed: [],
    });
    const [row] = await db().select().from(autopilotChannel);
    expect(row).toEqual({
      channelId,
      on: true,
      mode: "full",
      changes: { floor: 80 },
      plannedThrough: expect.any(Date),
      pending: {},
      notices: [],
      failures: 0,
      pausedAt: null,
    });
  });

  test("one channel's settings are not another's", async () => {
    const other = await newChannel("other");
    await change({ on: true, settings: { maxPerWeek: 1 } });
    expect(await its(other)).toMatchObject({
      on: false,
      settings: { maxPerWeek: 4 },
    });
  });

  test("changes at the same moment are all kept", async () => {
    const sent = [
      { floor: 80 },
      { reserve: 1 },
      { gentle: 5 },
      { quiet: false },
    ];
    const answers = await Promise.all(
      sent.map((settings) => change({ settings })),
    );
    expect(answers.map((a) => a.statusCode)).toEqual([200, 200, 200, 200]);
    expect((await its()).settings).toMatchObject(Object.assign({}, ...sent));
    await Promise.all([
      put("/api/autopilot", { dailyMax: 3 }),
      put("/api/autopilot", { weekShare: 50 }),
    ]);
    expect((await overview()).forAll).toEqual({ dailyMax: 3, weekShare: 50 });
  });

  test("what is out of range, or would switch a guardrail off, is refused and changes nothing", async () => {
    const before = await overview();
    const refused = async (url: string, payload: object) =>
      expect((await put(url, payload)).statusCode).toBe(422);
    const own = `/api/channels/${channelId}/autopilot`;
    for (const rail of AUTOPILOT_GUARDRAILS) {
      await refused(own, { on: true, [rail]: false });
      await refused(own, { settings: { [rail]: false } });
      await refused("/api/autopilot", { dailyMax: 1, [rail]: false });
    }
    await refused(own, { on: true, settings: { sensitive: "nothing" } });
    await refused(own, { settings: { floor: 0 } });
    await refused(own, {});
    for (const dailyMax of [0, 4, null])
      await refused("/api/autopilot", { dailyMax });
    for (const weekShare of [29, 91, 100])
      await refused("/api/autopilot", { weekShare });
    expect(await overview()).toEqual(before);
    expect((await log()).decisions).toEqual([]);
  });

  test("the database refuses a daily maximum that is none", async () => {
    await expect(
      db().insert(autopilot).values({ dailyMax: 0 }),
    ).rejects.toThrow();
    await expect(
      db().insert(autopilot).values({ dailyMax: 99 }),
    ).rejects.toThrow();
    await expect(db().insert(autopilot).values({ id: 2 })).rejects.toThrow();
  });

  test("not for a channel that is unknown, archived or of the sample workspace", async () => {
    const archived = await newChannel("old", { archivedAt: new Date() });
    const sample = await newChannel("sample", { sample: true });
    expect((await change({ on: true }, randomUUID())).statusCode).toBe(404);
    expect((await change({ on: true }, archived)).statusCode).toBe(409);
    expect((await change({ on: true }, sample)).statusCode).toBe(409);
    expect((await change({ on: true }, "x")).statusCode).toBeGreaterThan(399);
    expect(await db().select().from(autopilotChannel)).toEqual([]);
    await expect(
      db().transaction((tx) => lockAutopilot(tx, randomUUID())),
    ).rejects.toThrow("Channel not found");
  });

  test("who counts against the daily maximum waits for the one before", async () => {
    const order: string[] = [];
    let go = () => {};
    const held = new Promise<void>((r) => (go = r));
    let locked = () => {};
    const first = new Promise<void>((r) => (locked = r));
    const one = db().transaction(async (tx) => {
      await lockAutopilotForAll(tx);
      locked();
      await held;
      order.push("one");
    });
    await first;
    const two = db().transaction(async (tx) => {
      await lockAutopilotForAll(tx);
      order.push("two");
    });
    await expect
      .poll(
        async () =>
          (
            await db().execute(
              sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
            )
          ).rows.length,
      )
      .toBe(1);
    go();
    await Promise.all([one, two]);
    expect(order).toEqual(["one", "two"]);
  });
});

describe("the log of decisions", () => {
  test("what the owner did, one line each, and none for a change that changes nothing", async () => {
    await change({ on: true, mode: "full", settings: { before: "yes" } });
    await change({ on: true, settings: { before: "yes" } });
    await change({ mode: "full" });
    await change({ on: false });
    await put("/api/autopilot", { dailyMax: 2 });
    await put("/api/autopilot", { dailyMax: 3 });
    const { decisions, next } = await log();
    expect(next).toBeNull();
    expect(decisions.map((d) => [d.kind, d.channelId])).toEqual([
      ["for_all_changed", null],
      ["switched_off", channelId],
      ["settings_changed", channelId],
      ["switched_on", channelId],
      ["settings_changed", channelId],
      ["mode_changed", channelId],
    ]);
    expect(decisions[0]).toMatchObject({
      sort: "you",
      text: "Changed the settings for all channels",
      why: "At most 3 a day, and no new video past 70 % of the AI’s week.",
    });
  });

  test("a decision that is undone leaves no line", async () => {
    await expect(
      db().transaction(async (tx) => {
        await logDecision(tx, {
          kind: "resumed",
          channelId,
          details: {},
        });
        throw new Error("undone");
      }),
    ).rejects.toThrow("undone");
    expect((await log()).decisions).toEqual([]);
  });

  test("video, topic and hour; a time is on the clock of the channel", async () => {
    await db()
      .insert(channelPosting)
      .values({ channelId, timeZone: "Europe/Paris" });
    const videoId = await newVideo();
    const [scan] = await db()
      .insert(trendScan)
      .values({ channelId, date: "2027-01-06", input: {} as never })
      .returning();
    const [topic] = await db()
      .insert(trendTopic)
      .values({
        scanId: scan!.id,
        channelId,
        rank: 1,
        title: "One",
        url: "https://example.com/one",
        source: { type: "hacker_news" },
        signal: "",
        score: 91,
        why: "why",
        angle: "angle",
        keys: ["title:one"],
      })
      .returning();
    const hour = new Date("2027-01-06T17:00:00Z");
    const goesOut = hour.toISOString();
    await db().transaction(async (tx) => {
      await logDecision(tx, {
        kind: "hour_filled",
        channelId,
        videoId,
        topicId: topic!.id,
        hour,
        details: { title: "One", makeAt: goesOut },
      });
      await logDecision(tx, {
        kind: "told",
        channelId: null,
        details: { title: "One", goesOut },
      });
    });
    const [all, own] = (await log()).decisions;
    expect(own).toMatchObject({
      channelId,
      videoId,
      topicId: topic!.id,
      hour: goesOut,
      text: "Planned “One”",
    });
    expect(own!.why).toMatch(/starts on Wed,? 6 Jan,? 18:00\.$/);
    expect(all!.why).toMatch(/17:00 UTC unless/);

    // The line stays when its video and its topic are gone.
    await db().delete(video).where(eq(video.id, videoId));
    await db().delete(trendScan);
    expect((await log(`?channelId=${channelId}`)).decisions).toMatchObject([
      { videoId: null, topicId: null, text: "Planned “One”" },
    ]);
  });

  test("page by page, and by channel, video and sort", async () => {
    const other = await newChannel("other");
    const videoId = await newVideo();
    await db().transaction(async (tx) => {
      for (let i = 0; i < 5; i += 1)
        await logDecision(tx, {
          kind: "hour_empty",
          channelId,
          details: { why: "no_topic" },
        });
      await logDecision(tx, {
        kind: "video_made",
        channelId,
        videoId,
        details: { title: "One", repaired: false },
      });
      await logDecision(tx, { kind: "resumed", channelId: other, details: {} });
    });
    const seen: number[] = [];
    let before = "";
    for (const size of [3, 3, 1]) {
      const page = await log(`?limit=3${before}`);
      expect(page.decisions).toHaveLength(size);
      seen.push(...page.decisions.map((d) => d.id));
      before = `&before=${page.next}`;
    }
    expect(before).toBe("&before=null");
    expect(new Set(seen).size).toBe(7);
    expect(seen).toEqual([...seen].sort((a, b) => b - a));

    const kinds = async (query: string) =>
      (await log(query)).decisions.map((d) => d.kind);
    expect(await kinds(`?channelId=${other}`)).toEqual(["resumed"]);
    expect(await kinds(`?videoId=${videoId}`)).toEqual(["video_made"]);
    expect(await kinds("?show=videos")).toEqual(["video_made"]);
    expect(await kinds("?show=guardrails")).toHaveLength(5);
    const bad = await app.inject({
      method: "GET",
      url: "/api/autopilot/log?limit=0",
    });
    expect(bad.statusCode).toBe(422);
  });

  test("it goes with its channel; the other lines stay", async () => {
    const other = await newChannel("other");
    await change({ on: true });
    await change({ on: true }, other);
    await put("/api/autopilot", { dailyMax: 1 });
    expect((await deleteChannel(app, channelId)).statusCode).toBeLessThan(300);
    expect((await log()).decisions.map((d) => d.channelId)).toEqual([
      null,
      other,
    ]);
    expect(await db().select().from(autopilotChannel)).toMatchObject([
      { channelId: other, on: true },
    ]);
  });
});

describe("a change made from what is not stored any more", () => {
  const seen = async () => {
    const { on, mode, settings } = await its();
    return { on, mode, settings };
  };
  test("a draft, and switching on: refused, and nothing is changed or logged", async () => {
    const from = await seen();
    expect((await change({ on: true, mode: "ask" })).statusCode).toBe(200);
    const before = await its();
    const lines = (await log()).decisions.length;
    for (const old of [
      { mode: "full", settings: from.settings, from },
      { on: true, from },
      // Only the switch, or only one setting, is another.
      { mode: "full", from: { ...(await seen()), on: false } },
      {
        mode: "full",
        from: {
          ...(await seen()),
          settings: { ...before.settings, floor: 85 },
        },
      },
    ]) {
      const answer = await change(old);
      expect(answer.statusCode).toBe(409);
      expect(answer.json().error).toContain("was changed since");
    }
    expect(await its()).toEqual(before);
    expect((await log()).decisions).toHaveLength(lines);
    expect(
      (await change({ mode: "full", from: await seen() })).statusCode,
    ).toBe(200);
    expect((await change({ from: await seen() })).statusCode).toBe(422);
  });

  test("two at the same moment from the same state: one holds", async () => {
    const from = await seen();
    const codes = await Promise.all(
      (["full", "ask"] as const).map(
        async (mode) => (await change({ on: true, mode, from })).statusCode,
      ),
    );
    expect(codes.toSorted()).toEqual([200, 409]);
    expect((await its()).mode).toBe(codes[0] === 200 ? "full" : "ask");
  });

  test("the limits for all channels", async () => {
    const { forAll: from } = await overview();
    await put("/api/autopilot", { weekShare: 50 });
    expect(
      (await put("/api/autopilot", { weekShare: 75, from })).statusCode,
    ).toBe(409);
    // The other limit is as it was seen.
    expect(
      (await put("/api/autopilot", { dailyMax: 3, from })).statusCode,
    ).toBe(200);
    expect((await overview()).forAll).toEqual({ dailyMax: 3, weekShare: 50 });
  });
});
