import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { DEFAULT_BRAND_KIT } from "@media/scenes";
import {
  FinalInput,
  type StepClaimedJob,
  type WorkerInfo,
} from "@media/schema";
import { afterAll, beforeAll, expect, test } from "vitest";
import { recordEvent } from "../src/activity/events.js";
import { runMigrations } from "../src/db/migrate.js";
import { channel, step, video } from "../src/db/schema.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

// V12-59: a final's pictures are all drawn again only when the owner asked for
// it. What the worker does with that is tested there.

const fixture = (path: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../../worker/test/fixtures/${path}.json`, import.meta.url),
      "utf8",
    ),
  );
const NOW: WorkerInfo = {
  runtime: "linux-cpu",
  takesRedraw: true,
  measures: true,
};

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

const input = () =>
  FinalInput.parse({
    plan: (fixture("storyboard/plan") as { plan: unknown }).plan,
    script: fixture("script/en-script"),
    voice: {
      audioAssetId: randomUUID(),
      durationMs: 42_000,
      integratedLufs: -14,
      longestGapMs: 300,
      words: [{ text: "Git", startMs: 0, endMs: 300, highlight: false }],
    },
    brandKit: DEFAULT_BRAND_KIT,
    zone: { top: 1, bottom: 1, left: 1, right: 1 },
  });

/**
 * The last of these finals of one video, as its worker gets it. `made` finals
 * have a film; the owner asked for those of the versions in `asked`.
 */
async function start(
  versions: ("made" | "failed")[],
  asked: number[],
  by: WorkerInfo = NOW,
) {
  const [v] = await db()
    .insert(video)
    .values({ channelId, title: "Locks", topic: { type: "text", text: "x" } })
    .returning();
  for (const [i, was] of versions.entries())
    await db()
      .insert(step)
      .values({
        videoId: v!.id,
        kind: "final",
        version: i + 1,
        status: was === "made" ? "approved" : "failed",
        input: input(),
        output: was === "made" ? { any: true } : null,
      });
  const [row] = await db()
    .insert(step)
    .values({
      videoId: v!.id,
      kind: "final",
      version: versions.length + 1,
      input: input(),
    })
    .returning();
  for (const version of asked)
    await db().transaction((tx) =>
      recordEvent(tx, {
        type: "step_regenerated",
        actor: "owner",
        videoId: v!.id,
        step: { kind: "final", version },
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
  return (job.input as { redraw?: boolean }).redraw;
}

test("a film made again for another reason keeps its pictures", async () => {
  expect(await start([], [])).toBe(false);
  // A sound was swapped; the owner had asked for the version before.
  expect(await start(["made", "made"], [2])).toBe(false);
});

test("one the owner asked for is drawn again, after a failed try too", async () => {
  expect(await start(["made"], [2])).toBe(true);
  // Retried, or made again, since the one asked for failed.
  expect(await start(["made", "failed", "failed"], [2])).toBe(true);
});

test("a worker from before gets no new field", async () => {
  expect(
    await start(["made"], [2], { runtime: "linux-cpu", measures: true }),
  ).toBeUndefined();
});
