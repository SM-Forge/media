import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import type { AgentRunner } from "@media/agents";
import {
  StoryboardInput,
  StoryboardOutput,
  type Drawing,
  type StoryboardAnswer,
} from "@media/schema";
import {
  buildServer,
  JobQueue,
  JobService,
  runMigrations,
} from "@media/studio";
import {
  createHandlers,
  loadConfig,
  silentLog,
  StudioClient,
  Worker,
} from "@media/worker";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, test } from "vitest";
import { channel, step, video } from "../../apps/studio/src/db/schema.js";
import { freshDatabase } from "../../apps/studio/test/helpers/db.js";
import { channelInput } from "../../apps/studio/test/helpers/fixtures.js";
import type {} from "../../apps/studio/test/setup/services.js";

// V12-62 (FR-SB-6): the real worker plans, the real Studio saves the plan, and
// each drawing travels as a job of its own. Only the agent and Chrome are not real.
const TOKEN = "e2e-drawing-token";
let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let app: FastifyInstance;
let jobs: JobService;
let studioUrl: string;
const db = () => fresh.database.db;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url);
  jobs = new JobService(db(), queue);
  await jobs.start();
  app = buildServer({
    db: db(),
    jobs,
    workerToken: TOKEN,
    claimWaitMs: 500,
    claimPollMs: 50,
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  studioUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

const fixture = async (name: string): Promise<unknown> =>
  JSON.parse(
    await readFile(
      new URL(`../../apps/worker/test/fixtures/${name}.json`, import.meta.url),
      "utf8",
    ),
  );
const drawing: Drawing = {
  idea: "A desk in sand.",
  ground: "look",
  light: "#ffffff",
  svg: `<svg viewBox="0 0 1080 1920"><g id="sand">${'<rect width="9" height="9" fill="#cccccc"/>'.repeat(60)}</g></svg>`,
  moves: Array.from({ length: 10 }, (_, i) => ({
    id: "sand",
    prop: "y",
    from: 0,
    to: 90,
    on: null,
    delayMs: i * 1000,
    forMs: 500,
    ease: "out",
  })),
  loops: [],
  finish: [],
  particles: [],
  words: [],
  camera: [],
};

test("a storyboard with a drawing goes Studio → worker → Studio → worker → Studio", async () => {
  const [c] = await db().insert(channel).values(channelInput()).returning();
  const [v] = await db()
    .insert(video)
    .values({
      channelId: c!.id,
      title: "Aliases",
      topic: { type: "text", text: "git aliases" },
    })
    .returning();
  const input = StoryboardInput.parse({
    channelId: c!.id,
    language: "en",
    script: await fixture("script/en-script"),
    styleMd: "",
    captionStyle: "pop",
    agentOrder: ["claude-cli"],
    comment: null,
  });
  const [s] = await db()
    .insert(step)
    .values({ videoId: v!.id, kind: "storyboard", version: 1, input })
    .returning();
  await jobs.enqueueStep(s!.id);

  const answer = (
    (await fixture("storyboard/answers")) as StoryboardAnswer[]
  )[2]!;
  Object.assign(answer.scenes[2]!, {
    scene: "drawing@1",
    props: JSON.stringify({
      brief: "Seconds that fall like sand and bury a desk",
      instead: {
        scene: "big-words@1",
        props: {
          lines: [{ text: "Seconds", on: null, accent: true }],
          style: "slam",
          backdrop: null,
        },
      },
    }),
  });
  /** What was saved of the storyboard when each run of a drawing began. */
  const seen: { status: string; output: unknown; planned: boolean }[] = [];
  const saved = async () =>
    (await db().select().from(step).where(eq(step.id, s!.id)))[0]!;
  const agent: AgentRunner = {
    id: "claude-cli",
    run: async (task) => {
      const isDrawing = task.kind === "drawing";
      if (isDrawing) {
        const { status, output, draft } = await saved();
        seen.push({ status, output, planned: draft !== null });
      }
      return {
        ok: true,
        output: task.outputSchema.parse(isDrawing ? drawing : answer),
        agent: "claude-cli",
        durationMs: 1,
      };
    },
  };
  const tools = {
    exec: async () => ({
      code: 0,
      stdout: "",
      stderr: "",
      timedOut: false,
      durationMs: 1,
    }),
    stills: async () => undefined,
  };
  const config = loadConfig(
    { STUDIO_URL: studioUrl, WORKER_TOKEN: TOKEN, HEARTBEAT_MS: "200" },
    tmpdir(),
  );
  const worker = new Worker(
    config,
    new StudioClient(config.studioUrl, config.workerToken),
    createHandlers(
      { "claude-cli": agent },
      ...([undefined, undefined, undefined, undefined, undefined] as const),
      tools,
    ),
    silentLog,
  );
  const stop = new AbortController();
  const done = worker.run(stop.signal, 50);
  await expect
    .poll(async () => (await saved()).status, { timeout: 30_000 })
    .toBe("waiting_owner");
  stop.abort();
  await done;

  const now = { status: "running", output: null, planned: true };
  expect(seen).toEqual([now, now]);
  const row = await saved();
  expect(row.draft).toBeNull();
  expect(
    StoryboardOutput.parse(row.output).plan.scenes[2]!.props,
  ).toMatchObject({ instead: null, drawing: { idea: drawing.idea } });
});
