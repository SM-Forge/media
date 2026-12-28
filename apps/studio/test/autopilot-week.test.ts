import {
  AUTOPILOT_PRESETS,
  AutopilotMode,
  WeekPreview,
  type AutopilotSettings,
} from "@media/schema";
import { eq } from "drizzle-orm";
import { expect, test } from "vitest";
import { DAY } from "../src/autopilot/plan.js";
import { previewWeek } from "../src/autopilot/week.js";
import { autopilotChannel } from "../src/db/schema.js";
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
    { hour: at.toISOString(), title: "Manual", videoId, left: false },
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
    ...{ hour: slot.hour, ...pickOf(other), instead: slot.topic! },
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
    ...{ hour: slot.hour, ...pickOf(back), instead: other.title },
  });
  expect((await at()).topic).toBe(slot.topic);
  // Not without saying what it replaces, nor what is not there any more.
  for (const wrong of [
    pickOf(other),
    { ...pickOf(other), instead: other.title },
    { title: "Never seen", topicId: null, instead: slot.topic! },
  ])
    await expect(
      planner().pick(id, { hour: slot.hour, ...wrong }),
    ).rejects.toThrow("no longer available");

  await planner().leave(id, { hour: slot.hour, empty: true });
  const left = await week(id);
  expect(left.hours.map((h) => h.hour)).not.toContain(slot.hour);
  expect(left.taken).toContainEqual({
    ...{ hour: slot.hour, title: null, videoId: null, left: true },
  });
  await planner().leave(id, { hour: slot.hour, empty: false });
  expect((await week(id)).hours.map((h) => h.hour)).toContain(slot.hour);
});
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
