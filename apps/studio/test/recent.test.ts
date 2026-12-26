import { readFileSync } from "node:fs";
import {
  ScriptInput,
  StoryboardInput,
  StoryboardOutput,
  type ClaimedJob,
  type ResearchBrief,
  type ScriptOutput,
  type StepClaimedJob,
} from "@media/schema";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { runMigrations } from "../src/db/migrate.js";
import { channel, step, video } from "../src/db/schema.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

// V12-23, PRD FR-SC-4: the script job knows what the channel's last videos
// used, read when it starts: scripts queued together must differ too.

const worker = (path: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../../worker/test/fixtures/${path}.json`, import.meta.url),
      "utf8",
    ),
  );
const written = worker("script/en-script") as ScriptOutput;

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let jobs: JobService;
const channels: string[] = [];
const db = () => fresh.database.db;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url);
  jobs = new JobService(db(), queue);
  await jobs.start();
  for (const slug of ["one", "two"]) {
    const [c] = await db()
      .insert(channel)
      .values({ ...channelInput(), slug })
      .returning();
    channels.push(c!.id);
  }
}, 60_000);
afterAll(async () => {
  await queue?.stop();
  await fresh?.drop();
});

let minutes = 0;
/** A video, each newer than the one before. */
async function newVideo(title: string, at = 0): Promise<string> {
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
  return v!.id;
}
const stored = (
  videoId: string,
  output: unknown,
  version = 1,
  kind: "script" | "storyboard" = "script",
) =>
  db()
    .insert(step)
    .values({ videoId, kind, version, status: "approved", output });
async function queued(videoId: string): Promise<string> {
  const input: ScriptInput = {
    title: "Git aliases",
    language: "en",
    brief: worker("research/text-brief") as ResearchBrief,
    styleMd: "",
    ctaKeyword: "GIT",
    agentOrder: ["claude-cli"],
    comment: null,
  };
  const [row] = await db()
    .insert(step)
    .values({ videoId, kind: "script", version: 1, input })
    .returning();
  await jobs.enqueueStep(row!.id);
  return row!.id;
}
async function claim(): Promise<StepClaimedJob> {
  const job = (await jobs.claim({
    waitMs: 5_000,
    pollMs: 50,
  })) as ClaimedJob;
  if (!("stepId" in job)) throw new Error("not a step");
  return job;
}
const recentOf = (job: StepClaimedJob) => ScriptInput.parse(job.input).recent;

test("a script starts knowing the latest script of the channel's other videos, newest first", async () => {
  const old = await newVideo("From before");
  await stored(old, {
    ...written,
    story: undefined,
    ending: undefined,
    hooks: written.hooks.map(({ text, why }) => ({ text, why })),
  });
  const twice = await newVideo("Told twice");
  await stored(twice, { ...written, chosenHook: 0 });
  await stored(
    twice,
    { ...written, story: { shape: "scale", why: "a number" }, ending: "vote" },
    2,
  );
  await stored(await newVideo("Another channel", 1), written);
  const first = await newVideo("First of two");
  const second = await newVideo("Second of two");
  const ids = [await queued(first), await queued(second)];

  const a = await claim();
  expect(ids).toContain(a.stepId);
  const known = [
    {
      title: "Told twice",
      hook: "Three aliases, one minute, less typing.",
      hookKind: "result",
      shape: "scale",
      ending: "vote",
      closing: "Comment GIT and I will send you the full alias list.",
    },
    {
      title: "From before",
      hook: "Three aliases, one minute, less typing.",
      closing: "Comment GIT and I will send you the full alias list.",
    },
  ];
  expect(recentOf(a)).toEqual(known);
  await jobs.complete(a.id, { output: written, assetIds: [] });

  // Queued together with the first, it still knows what the first one used.
  const b = await claim();
  expect(recentOf(b)).toHaveLength(3);
  expect(recentOf(b)).toContainEqual({
    title: a.stepId === ids[0] ? "First of two" : "Second of two",
    hook: "Three aliases, one minute, less typing.",
    hookKind: "result",
    shape: "how_to",
    ending: "offer",
    closing: "Comment GIT and I will send you the full alias list.",
  });
  // The page reads the same memory, to flag a repeat.
  const [row] = await db().select().from(step).where(eq(step.id, b.stepId));
  expect(ScriptInput.parse(row!.input).recent).toEqual(recentOf(b));
});

test("a storyboard starts knowing the scenes and the look of the channel's last videos (FR-SB-7)", async () => {
  const board = StoryboardOutput.parse(worker("storyboard/plan"));
  const looked = structuredClone(board);
  looked.plan.look = "print";
  for (const s of looked.plan.scenes) s.side = "dark";
  await stored(await newVideo("From before the looks"), board, 1, "storyboard");
  const last = await newVideo("With a look");
  await stored(last, board, 1, "storyboard");
  await stored(last, looked, 2, "storyboard");
  await stored(await newVideo("Elsewhere", 1), looked, 1, "storyboard");
  const input = StoryboardInput.parse({
    channelId: channels[0],
    language: "en",
    script: written,
    styleMd: "",
    captionStyle: "pop",
    agentOrder: ["claude-cli"],
    comment: null,
  });
  const videoId = await newVideo("Now");
  const [row] = await db()
    .insert(step)
    .values({ videoId, kind: "storyboard", version: 1, input })
    .returning();
  await jobs.enqueueStep(row!.id);
  // Whatever else waits in the queue comes first.
  let job = await claim();
  while (job.kind !== "storyboard") job = await claim();
  const { recent } = StoryboardInput.parse(job.input);
  const scenes = board.plan.scenes.map((s) => s.scene.split("@")[0]);
  expect(recent).toEqual([
    { title: "With a look", look: "print", scenes },
    { title: "From before the looks", scenes },
  ]);
});
