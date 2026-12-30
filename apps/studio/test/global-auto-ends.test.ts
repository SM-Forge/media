import { rmSync } from "node:fs";
import { effectiveMode, STEP_KINDS, type Mode } from "@media/schema";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, test } from "vitest";
import { listEvents, markRead, notifications } from "../src/activity/events.js";
import { runMigrations } from "../src/db/migrate.js";
import { channel, step, video } from "../src/db/schema.js";
import { buildServer } from "../src/index.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import { migrationsUpTo } from "./helpers/migrations.js";

// V14-8 (#403, ADR-M30): Autopilot replaces the switch "Global auto". No video
// in work changes how it runs, and the owner is told once.

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let old: string;
const db = () => fresh.database.db;
type Modes = Partial<Record<string, Mode>>;

beforeEach(async () => {
  fresh = await freshDatabase();
  old = migrationsUpTo(43);
  await runMigrations(fresh.database, old);
}, 60_000);
afterEach(async () => {
  rmSync(old, { recursive: true, force: true });
  await fresh.drop();
});

/** What the version before did: `effectiveMode` with the switch, as it was. */
const before = (
  on: boolean,
  own: Mode | undefined,
  its: Mode | undefined,
  keeps: boolean,
) => (on && !(keeps && own === "manual") ? "auto" : (own ?? its ?? "manual"));

const KINDS = STEP_KINDS.filter((k) => k !== "topic");
const CHANNEL: Modes = { research: "auto", voice: "manual" };
const OWN: Modes[] = [
  {},
  { script: "manual", final: "manual", thumbnail: "auto" },
  Object.fromEntries(KINDS.map((k) => [k, "manual" as const])),
];

async function seed(on: boolean) {
  await db().execute(sql`update settings set global_auto = ${on}`);
  const [c] = await db()
    .insert(channel)
    .values({ ...channelInput(), defaultModes: CHANNEL })
    .returning();
  const all = [];
  for (const [i, modes] of OWN.entries())
    for (const startAt of [null, new Date("2027-01-06T01:00:00Z")]) {
      const [v] = await db()
        .insert(video)
        .values({
          channelId: c!.id,
          title: `Video ${i} ${startAt ? "at an hour" : "now"}`,
          topic: { type: "text", text: "git" },
          modes,
          startAt,
        })
        .returning();
      all.push(v!);
    }
  return { channelId: c!.id, all };
}
const everything = async () => {
  const { rows } = await db().execute<{ t: string }>(
    sql`select table_name as t from information_schema.tables where table_schema = 'public' order by 1`,
  );
  const out: Record<string, unknown> = {};
  for (const { t } of rows)
    out[t] = (
      await db().execute(sql.raw(`select to_jsonb(x) as x from "${t}" x`))
    ).rows;
  return out;
};

test("on: each video in work runs every later step as it did, and the owner is told once", async () => {
  const { all } = await seed(true);
  await runMigrations(fresh.database);
  for (const was of all) {
    const [v] = await db().select().from(video).where(eq(video.id, was.id));
    for (const kind of KINDS)
      expect(
        effectiveMode({
          stepOverride: v!.modes[kind],
          channelDefault: CHANNEL[kind],
        }),
        `${was.title}: ${kind}`,
      ).toBe(
        before(
          true,
          was.modes[kind],
          CHANNEL[kind],
          kind === "final" && !!was.startAt,
        ),
      );
    // Nothing else of it moved, not even when it was last changed.
    expect({ ...v, modes: null }).toEqual({ ...was, modes: null });
  }
  const news = await notifications(db());
  expect(news.unread).toBe(1);
  expect(news.events).toMatchObject([
    { type: "global_auto_changed", actor: "system", read: false },
  ]);
  await markRead(db(), { id: news.events[0]!.id });
  // Started again, it says nothing more.
  await runMigrations(fresh.database);
  expect((await notifications(db())).unread).toBe(0);
  expect((await listEvents(db(), { limit: 50 })).events).toHaveLength(1);
});

test("off: nothing changes for anybody, and nothing is told", async () => {
  await seed(false);
  const was = await everything();
  // Compare exactly 0043 to 0044. Later migrations add unrelated tables.
  const target = migrationsUpTo(44);
  try {
    await runMigrations(fresh.database, target);
  } finally {
    rmSync(target, { recursive: true, force: true });
  }
  expect(await everything()).toEqual(was);
});

test("a finished video keeps its modes, unless a step of it is being made again", async () => {
  const { all } = await seed(true);
  const [still, again] = all;
  await db().update(video).set({ status: "done" });
  await db()
    .insert(step)
    .values([
      { videoId: still!.id, kind: "publish_pack", version: 1, status: "stale" },
      {
        videoId: still!.id,
        kind: "publish_pack",
        version: 2,
        status: "approved",
      },
      {
        videoId: again!.id,
        kind: "publish_pack",
        version: 1,
        status: "running",
      },
    ]);
  await runMigrations(fresh.database);
  const modes = async (id: string) =>
    (await db().select().from(video).where(eq(video.id, id)))[0]!.modes;
  expect(await modes(still!.id)).toEqual(still!.modes);
  expect(await modes(again!.id)).toMatchObject({ publish_pack: "auto" });
});

test("the version before starts on this database, with its switch off", async () => {
  const { all } = await seed(true);
  await runMigrations(fresh.database);
  const now = await everything();
  await runMigrations(fresh.database, old);
  expect(await everything()).toEqual(now);
  const { rows } = await db().execute(sql`select global_auto from settings`);
  expect(rows).toEqual([{ global_auto: false }]);
  // By its own rule, its videos in work run the same there.
  const [v] = await db().select().from(video).where(eq(video.id, all[0]!.id));
  for (const kind of KINDS)
    expect(before(false, v!.modes[kind], CHANNEL[kind], false)).toBe("auto");
});

test("the API has no such switch", async () => {
  await runMigrations(fresh.database);
  const app = buildServer({ db: db() });
  try {
    const get = await app.inject({ method: "GET", url: "/api/settings" });
    expect(get.json()).not.toHaveProperty("globalAuto");
    const put = await app.inject({
      method: "PUT",
      url: "/api/settings",
      payload: { globalAuto: true },
    });
    expect(put.statusCode).toBe(422);
  } finally {
    await app.close();
  }
});
