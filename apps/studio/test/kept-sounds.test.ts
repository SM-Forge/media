import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  commentLine,
  PreviewInput,
  type PlacedSound,
  type StepClaimedJob,
  type WorkerInfo,
} from "@media/schema";
import { afterAll, beforeAll, expect, test } from "vitest";
import { recordEvent } from "../src/activity/events.js";
import { runMigrations } from "../src/db/migrate.js";
import { asset, channel, step, video, videoComment } from "../src/db/schema.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

// V12-55: a preview made again starts with the sounds of the last one. Which
// ones the worker keeps is tested there.

const fixture = (path: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../../worker/test/fixtures/${path}.json`, import.meta.url),
      "utf8",
    ),
  );
const NOW: WorkerInfo = { runtime: "linux-cpu", keepsSounds: true };

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let jobs: JobService;
let channelId: string;
const db = () => fresh.database.db;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url);
  jobs = new JobService(db(), queue);
  await jobs.start();
  const [c] = await db().insert(channel).values(channelInput()).returning();
  channelId = c!.id;
}, 60_000);
afterAll(async () => {
  await queue?.stop();
  await fresh?.drop();
});

const input = (comment: string | null = null) =>
  PreviewInput.parse({
    storyboardStepVersion: 1,
    voiceStepVersion: 1,
    title: "Locks",
    plan: (fixture("storyboard/plan") as { plan: unknown }).plan,
    script: fixture("script/en-script"),
    voice: {
      audioAssetId: randomUUID(),
      durationMs: 42_000,
      integratedLufs: -14,
      longestGapMs: 300,
      words: [{ text: "Git", startMs: 0, endMs: 300, highlight: false }],
    },
    styleMd: "",
    agentOrder: ["claude-cli"],
    comment,
  });

const DAY_MS = 24 * 60 * 60 * 1000;
/** A file that lasts this long; undefined: deleted. */
async function file(days?: number) {
  const id = randomUUID();
  if (days !== undefined)
    await db()
      .insert(asset)
      .values({
        id,
        kind: "sound",
        objectKey: `ttl-60d/x/${id}`,
        ttlClass: "60d",
        bytes: 1,
        sha256: "0".repeat(64),
        mime: "audio/flac",
        expiresAt: new Date(Date.now() + days * DAY_MS),
      });
  return id;
}
const sound = (assetId: string): PlacedSound => ({
  id: "m1",
  by: "moment",
  atMs: 100,
  hear: "a key",
  why: "",
  gainDb: -8,
  chosen: null,
  choices: [
    {
      sound: "sonniss-a",
      title: "A key",
      collection: "A set",
      source: "Sonniss GDC",
      licence: "Sonniss-GDC",
      credit: null,
      page: null,
      assetId,
      durationMs: 500,
      leadMs: 40,
    },
  ],
});

/** A second preview of a video whose first one placed these, as its worker gets it. */
async function start(
  sounds: PlacedSound[],
  {
    by = NOW,
    asked = false,
    failed = false,
  }: { by?: WorkerInfo; asked?: boolean; failed?: boolean } = {},
) {
  const [v] = await db()
    .insert(video)
    .values({ channelId, title: "Locks", topic: { type: "text", text: "x" } })
    .returning();
  const read = {
    atMs: 3000,
    text: "Read already",
    context: { scene: null, words: "" },
  };
  const versions = [
    {
      versions: 1,
      output: { storyboardStepVersion: 1, voiceStepVersion: 1, sounds },
    },
    // One without sounds does not hide them.
    ...(failed
      ? [
          {
            output: {
              storyboardStepVersion: 1,
              voiceStepVersion: 1,
              noSounds: "failed",
            },
          },
        ]
      : []),
  ];
  let first = "";
  for (const [i, { output }] of versions.entries()) {
    const [made] = await db()
      .insert(step)
      .values({
        videoId: v!.id,
        kind: "preview",
        version: i + 1,
        status: "approved",
        input: input(commentLine(read)),
        output,
      })
      .returning();
    first ||= made!.id;
  }
  await db()
    .insert(videoComment)
    .values(
      [read, { ...read, atMs: 7000, text: "Not this sound" }].map((c) => ({
        ...c,
        videoId: v!.id,
        stepId: first,
      })),
    );
  const version = versions.length + 1;
  const [row] = await db()
    .insert(step)
    .values({ videoId: v!.id, kind: "preview", version, input: input() })
    .returning();
  if (asked)
    await db().transaction((tx) =>
      recordEvent(tx, {
        type: "step_regenerated",
        actor: "owner",
        videoId: v!.id,
        step: { kind: "preview", version },
      }),
    );
  await jobs.enqueueStep(row!.id);
  const job = (await jobs.claim({
    waitMs: 5_000,
    pollMs: 50,
    worker: by,
  })) as StepClaimedJob;
  expect(job.stepId).toBe(row!.id);
  await db().transaction((tx) => jobs.stop(tx, job.id));
  await db().update(step).set({ status: "failed" });
  return PreviewInput.parse(JSON.parse(JSON.stringify(job.input))).before;
}

test("the last sounds go with the job: what was commented since, and which files are gone", async () => {
  const [there, soon, deleted] = [
    await file(30),
    await file(0.5),
    await file(),
  ];
  const sounds = [sound(there), sound(soon), sound(deleted)];
  const before = await start(sounds, { failed: true });
  expect(before).toMatchObject({
    sounds,
    commented: [7000],
    gone: [soon, deleted],
    voice: { durationMs: 42_000 },
  });
});

test("a version the owner asked for, or a worker from before, gets none", async () => {
  const sounds = [sound(await file(30))];
  expect(await start(sounds, { asked: true })).toBeUndefined();
  expect(await start(sounds, { by: { runtime: "linux-cpu" } })).toBeUndefined();
});
