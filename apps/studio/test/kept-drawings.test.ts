import { readFileSync } from "node:fs";
import {
  drawnFrom,
  StoryboardInput,
  StoryboardOutput,
  type Drawing,
  type StepClaimedJob,
  type WorkerInfo,
} from "@media/schema";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { runMigrations } from "../src/db/migrate.js";
import { channel, step, video, videoComment } from "../src/db/schema.js";
import { JobQueue } from "../src/jobs/queue.js";
import { JobService } from "../src/jobs/service.js";
import { freshDatabase } from "./helpers/db.js";
import { channelInput } from "./helpers/fixtures.js";

// V12-52 (FR-SB-6): a storyboard made again starts with the drawings it may
// keep. Which ones the worker keeps is tested there.

const worker = (path: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../../worker/test/fixtures/${path}.json`, import.meta.url),
      "utf8",
    ),
  );
const NOW: WorkerInfo = { runtime: "linux-cpu", keepsDrawings: true };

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

const drawing = (idea: string): Drawing => ({
  idea,
  ground: "look",
  light: "#ffffff",
  svg: '<svg viewBox="0 0 1080 1920"><rect width="9" height="9"/></svg>',
  moves: [],
  loops: [],
  finish: [],
  particles: [],
  words: [],
  camera: [],
});
const BRIEF = "The inside of a lock while its key turns";
/** The scenes that are drawn: one in the problem, one in the third step. */
const [ONE, TWO] = [1, 7];
/** A plan with these drawings; a scene without one stays as it was. */
function board(one?: Drawing, two?: Drawing): StoryboardOutput {
  const b = StoryboardOutput.parse(worker("storyboard/plan"));
  for (const [i, d] of [
    [ONE!, one],
    [TWO!, two],
  ] as const)
    if (d)
      Object.assign(b.plan.scenes[i]!, {
        scene: "drawing@1",
        props: { brief: `${BRIEF} (${i})`, instead: null, drawing: d },
      });
  return b;
}
const input = () =>
  StoryboardInput.parse({
    channelId,
    language: "en",
    script: worker("script/en-script"),
    styleMd: "",
    captionStyle: "pop",
    agentOrder: ["claude-cli"],
    comment: null,
  });
interface Case {
  /** What the storyboard was, version after version; null: it failed. */
  versions: (StoryboardOutput | null)[];
  /** The owner's own words. */
  asked?: string;
  /** Left on the video: the scene and what was heard. */
  left?: { scene: string | null; words: string; resolved?: boolean }[];
  by?: WorkerInfo | undefined;
}
/** Makes the storyboard once more, and claims its job. */
async function start({ versions, asked, left = [], ...rest }: Case) {
  const [v] = await db()
    .insert(video)
    .values({ channelId, title: "Locks", topic: { type: "text", text: "x" } })
    .returning();
  let first = "";
  for (const [i, output] of versions.entries()) {
    const [made] = await db()
      .insert(step)
      .values({
        videoId: v!.id,
        kind: "storyboard",
        version: i + 1,
        status: output ? "approved" : "failed",
        input: input(),
        output,
      })
      .returning();
    first ||= made!.id;
  }
  for (const { scene, words, resolved } of left)
    await db()
      .insert(videoComment)
      .values({
        videoId: v!.id,
        stepId: first,
        atMs: 1000,
        text: "Not like this",
        context: { scene, words },
        resolvedAt: resolved ? new Date(0) : null,
      });
  const [row] = await db()
    .insert(step)
    .values({
      videoId: v!.id,
      kind: "storyboard",
      version: versions.length + 1,
      input: input(),
      comment: asked ?? null,
    })
    .returning();
  await jobs.enqueueStep(row!.id);
  const by = "by" in rest ? rest.by : NOW;
  const job = (await jobs.claim({
    waitMs: 5_000,
    pollMs: 50,
    worker: by,
  })) as StepClaimedJob;
  expect(job.stepId).toBe(row!.id);
  await jobs.stop(job.id);
  await db().update(step).set({ status: "failed" }).where(eq(step.id, row!.id));
  // As the worker gets it.
  return JSON.parse(JSON.stringify(job.input)) as Record<string, unknown>;
}
const ideas = async (c: Case) =>
  StoryboardInput.parse(await start(c)).drawn?.map((d) => d.drawing.idea);
const [A, B] = [drawing("a"), drawing("b")];

test("the drawings of the last version go with the job, with what they were made from", async () => {
  const last = board(A, B);
  const { drawn } = StoryboardInput.parse(
    await start({ versions: [board(drawing("old")), last], asked: "Faster" }),
  );
  expect(drawn).toEqual([
    { drawing: A, madeFrom: drawnFrom(input(), last.plan, ONE!) },
    { drawing: B, madeFrom: drawnFrom(input(), last.plan, TWO!) },
  ]);
});

test("a first version, or one without drawings, has none", async () => {
  expect(await start({ versions: [] })).not.toHaveProperty("drawn");
  expect(await start({ versions: [board()] })).not.toHaveProperty("drawn");
});

test("a version that failed in between does not lose them", async () => {
  expect(await ideas({ versions: [board(A), null] })).toEqual(["a"]);
});

test("one that gave its place to another scene is not taken from an older version", async () => {
  expect(await ideas({ versions: [board(A), board()] })).toBeUndefined();
});

test("after the owner edited the brief around it, it still says what it was made from", async () => {
  const edited = board(A);
  (edited.plan.scenes[ONE!]!.props as { brief: string }).brief += ", at night";
  const { drawn } = StoryboardInput.parse(
    await start({ versions: [board(A), edited] }),
  );
  expect(drawn![0]!.madeFrom).toMatchObject({ brief: `${BRIEF} (${ONE})` });
});

const on = (scene: string | null, words: string, resolved = false) => ({
  scene,
  words,
  resolved,
});
test.each<[string, Omit<Case, "versions">, string[] | undefined]>([
  [
    "on another scene keeps both",
    { left: [on("terminal@1", "three aliases")] },
    ["a", "b"],
  ],
  [
    "on a drawing leaves that one out",
    { left: [on("drawing@1", "times on a busy day.")] },
    ["b"],
  ],
  [
    "on a drawing nobody can tell leaves out both",
    { left: [on("drawing@1", "")] },
    undefined,
  ],
  [
    "that is resolved does not count",
    { left: [on("drawing@1", "", true)] },
    ["a", "b"],
  ],
  [
    "in the owner's own words, about a drawing, leaves out both",
    { asked: "Le dessin est trop sombre" },
    undefined,
  ],
])("a comment %s", async (_, c, kept) => {
  expect(await ideas({ versions: [board(A, B)], ...c })).toEqual(kept);
});
test("a worker from before gets a job without them, and does not refuse it", async () => {
  for (const by of [undefined, { runtime: "linux-cpu" as const }])
    expect(await start({ versions: [board(A)], by })).not.toHaveProperty(
      "drawn",
    );
});
