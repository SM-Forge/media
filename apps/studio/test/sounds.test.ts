import {
  PreviewInput,
  type PlacedSound,
  type ScriptOutput,
  type StoryboardOutput,
} from "@media/schema";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { runMigrations } from "../src/db/migrate.js";
import { channel, libraryItem, step, video } from "../src/db/schema.js";
import type { JobService } from "../src/jobs/service.js";
import { inputAtStart } from "../src/pipeline/recent.js";
import { PipelineService } from "../src/pipeline/service.js";
import { banSound, keepSounds } from "../src/pipeline/sounds.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";
import { placedSound, soundChoice } from "./helpers/sounds.js";

// PRD FR-SD-4: what the owner's choices teach the Studio about sounds.

const worker = (path: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../../worker/test/fixtures/${path}.json`, import.meta.url),
      "utf8",
    ),
  );

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
const channels: string[] = [];
const db = () => fresh.database.db;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  for (const slug of ["one", "two"]) {
    const [c] = await db()
      .insert(channel)
      .values({ ...channelInput(), slug })
      .returning();
    channels.push(c!.id);
  }
}, 60_000);
afterAll(() => fresh?.drop());
beforeEach(async () => {
  await db().delete(step);
  await db().delete(video);
  await db().delete(libraryItem);
});

const about = (sound: string) => {
  const {
    sound: id,
    title,
    collection,
    source,
    licence,
    credit,
    page,
  } = soundChoice(sound);
  return { sound: id, title, collection, source, licence, credit, page };
};
const preview = (sounds?: PlacedSound[]) => ({
  storyboardStepVersion: 1,
  voiceStepVersion: 1,
  ...(sounds && { sounds }),
});

let minutes = 0;
async function newVideo(title: string, at = 0) {
  minutes += 1;
  const [v] = await db()
    .insert(video)
    .values({
      channelId: channels[at]!,
      title,
      topic: { type: "text", text: title },
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, minutes)),
    })
    .returning();
  return v!;
}
/** The finished video is approved with these sounds. */
const keep = async (title: string, sounds?: PlacedSound[]) => {
  const v = await newVideo(title);
  await db().transaction((tx) =>
    keepSounds(tx, v, { preview: { version: 1, output: preview(sounds) } }),
  );
};
const items = async () =>
  (await db().select().from(libraryItem).orderBy(libraryItem.key)).map(
    ({ key, meta, licence, source }) => ({ key, meta, licence, source }),
  );
/** What a preview of the first channel starts with. */
async function atStart() {
  const v = await newVideo("Now");
  const input = PreviewInput.parse({
    ...preview(),
    title: "Now",
    plan: (worker("storyboard/plan") as StoryboardOutput).plan,
    script: worker("script/en-script") as ScriptOutput,
    voice: {
      audioAssetId: "6f1c1b7e-0000-4000-8000-0000000000a1",
      durationMs: 42_106,
      integratedLufs: -14.3,
      longestGapMs: 357,
      words: [{ text: "Three", startMs: 10, endMs: 340, highlight: false }],
    },
    styleMd: "",
    agentOrder: ["claude-cli"],
    comment: null,
  });
  const [row] = await db()
    .insert(step)
    .values({ videoId: v.id, kind: "preview", version: 1, input })
    .returning();
  const { banned, recent, kept } = PreviewInput.parse(
    await db().transaction((tx) => inputAtStart(tx, row!)),
  );
  return { banned, recent, kept };
}

test("the sounds of a finished video are kept once, with their licence and what they were heard as", async () => {
  await keep("First", [
    placedSound("m1", ["cc0-a", "cc0-b"], { chosen: 1 }),
    placedSound("m2", ["cc0-c"], { chosen: null }),
    placedSound("s1", ["cc0-d"], { by: "movement", hear: "It whips in" }),
    placedSound("m3", [soundChoice("cc0-e", { licence: "CC-BY-NC-4.0" })]),
  ]);
  const memory = { collection: "A set", credit: null, page: null };
  const kept = { licence: "Sonniss-GDC", source: "Sonniss GDC" };
  expect(await items()).toEqual([
    {
      key: "cc0-b",
      ...kept,
      meta: {
        ...memory,
        title: "Title of cc0-b",
        heardAs: ["a door shuts"],
        banned: false,
      },
    },
    {
      key: "cc0-d",
      ...kept,
      meta: {
        ...memory,
        title: "Title of cc0-d",
        heardAs: [],
        banned: false,
      },
    },
  ]);

  // Kept again: the new words come first, the same ones once.
  await keep("Second", [placedSound("m1", ["cc0-b"], { hear: "a safe" })]);
  await keep("Third", [placedSound("m1", ["cc0-b"])]);
  expect(await items()).toHaveLength(2);
  expect((await items())[0]!.meta).toMatchObject({
    heardAs: ["a safe", "a door shuts"],
  });
  // A preview from before the sounds teaches nothing.
  await keep("Old");
  expect(await items()).toHaveLength(2);
});

test("a preview starts knowing the bans, the kept sounds, and what the channel's last videos played", async () => {
  await keep("Kept", [
    placedSound("m1", ["cc0-a"]),
    placedSound("m2", ["cc0-b"]),
  ]);
  await banSound(db(), about("cc0-b"), true);
  await banSound(db(), about("cc0-c"), true);
  for (const [title, at, sounds] of [
    ["Before", 0, [placedSound("m1", ["cc0-x", "cc0-y"], { chosen: 1 })]],
    ["Silent", 0, [placedSound("m1", ["cc0-z"], { chosen: null })]],
    ["Elsewhere", 1, [placedSound("m1", ["cc0-w"])]],
  ] as const) {
    const v = await newVideo(title, at);
    await db()
      .insert(step)
      .values({
        videoId: v.id,
        kind: "preview",
        version: 1,
        status: "approved",
        output: preview([...sounds]),
      });
  }
  const { banned, ...rest } = await atStart();
  expect(new Set(banned)).toEqual(new Set(["cc0-b", "cc0-c"]));
  expect(rest).toEqual({
    recent: ["cc0-y"],
    kept: [{ sound: "cc0-a", heardAs: "a door shuts" }],
  });
});

test("a ban taken back leaves what was kept, and nothing of what was not", async () => {
  await keep("Kept", [placedSound("m1", ["cc0-a"])]);
  for (const banned of [true, true, false, false])
    for (const sound of ["cc0-a", "cc0-b"])
      await banSound(db(), about(sound), banned);
  expect(await items()).toMatchObject([
    { key: "cc0-a", meta: { banned: false, heardAs: ["a door shuts"] } },
  ]);
});

test("an effect the owner added under the same key is theirs", async () => {
  await db()
    .insert(libraryItem)
    .values({
      scope: "global",
      kind: "sfx",
      key: "cc0-a",
      version: 1,
      meta: { mine: true },
      licence: "own",
      source: "owner",
    });
  await keep("Kept", [placedSound("m1", ["cc0-a"])]);
  await expect(banSound(db(), about("cc0-a"), true)).rejects.toThrow(
    /another item/,
  );
  expect(await items()).toMatchObject([{ meta: { mine: true } }]);
  expect((await atStart()).kept).toEqual([]);
});

test("an edit of a preview only chooses among its own sounds", async () => {
  // Refused before any job.
  const jobs = { onApproved: () => undefined } as unknown as JobService;
  const pipeline = new PipelineService(db(), jobs);
  const v = await newVideo("Edited");
  const made = preview([placedSound("m1", ["cc0-a", "cc0-b"])]);
  const [row] = await db()
    .insert(step)
    .values({
      videoId: v.id,
      kind: "preview",
      version: 1,
      status: "waiting_owner",
      input: {},
      output: made,
    })
    .returning();
  for (const output of [
    preview([placedSound("m1", ["cc0-a", "cc0-c"])]),
    preview([placedSound("m1", ["cc0-a", "cc0-b"], { atMs: 1 })]),
    { ...made, voiceStepVersion: 2 },
    preview(),
  ])
    await expect(
      pipeline.gate(row!.id, { action: "edit", output }),
    ).rejects.toThrow(/only choose among its own sounds/);
});
