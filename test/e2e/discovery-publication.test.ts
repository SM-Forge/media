import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { ClaudeCliRunner } from "@media/agents";
import { STEP_KINDS, TopicLibraryQuery } from "@media/schema";
import {
  buildServer,
  JobQueue,
  JobService,
  type ServerDeps,
} from "@media/studio";
import {
  createHandlers,
  loadConfig,
  silentLog,
  StudioClient,
  Worker,
  type Fetch,
} from "@media/worker";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { INITIAL_COSTS } from "../../apps/studio/src/ai-limits/decision.js";
import { Planner } from "../../apps/studio/src/autopilot/planner.js";
import { selectionsIn } from "../../apps/studio/src/autopilot/selection.js";
import {
  channel,
  channelDiscovery,
  step,
  topicHistory,
  trendScan,
  trendTopic,
  video,
} from "../../apps/studio/src/db/schema.js";
import { PipelineService } from "../../apps/studio/src/pipeline/service.js";
import { TopicLibrary } from "../../apps/studio/src/trends/library.js";
import { TrendService } from "../../apps/studio/src/trends/service.js";
import { VideoService } from "../../apps/studio/src/videos/service.js";
import {
  begin,
  close,
  db,
  finish,
  open,
  run,
  studio,
  world,
  yes,
} from "../../apps/studio/test/helpers/one-yes-world.js";
import {
  AT,
  HOUR,
  MINUTE,
} from "../../apps/studio/test/helpers/posting-world.js";
import type {} from "../../apps/studio/test/setup/services.js";

// V15-12 (#448), FR-TP-2, FR-AP-*: one topic's whole way through the real
// services — daily search, scoring, selection over two refreshes, the video
// and its posts. Offline: recorded source answers, a replayed CLI, simulated
// platforms and Telegram, a clock the test moves. The production steps between
// research and the finished film have their own tests and are written here.

const TOKEN = "e2e-discovery-token";
/** Thursday 7 January 2027, 18:00 in Paris: the channel posts on Thursdays. */
const HOUR_AT = AT + 24 * HOUR;

let queue: JobQueue;
let app: ReturnType<typeof buildServer>;
let url: string;

beforeAll(async () => {
  await open();
  queue = new JobQueue(world.url);
  await queue.start();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await close();
});

/** What the source lists, by the day of the search. */
let listed: string[] = [];
const fetch: Fetch = async () =>
  new Response(
    JSON.stringify({
      hits: listed.map((name, i) => ({
        objectID: name,
        title: `${name} explained`,
        url: `https://example.org/${name}`,
        points: 100 - i,
        num_comments: 10,
        created_at: new Date().toISOString(),
      })),
    }),
  );

test("discovered, scored, selected through refreshes, made and posted once", async () => {
  await begin(
    { ideas: [], never: [], byHand: true, variety: false },
    {
      hours: [{ time: "18:00", days: [4] }],
    },
  );
  const channelId = world.channelId;
  await db()
    .update(channel)
    .set({
      topicSources: [{ type: "hacker_news" }],
      agentOrder: ["claude-cli"],
    })
    .where(eq(channel.id, channelId));
  await db().insert(channelDiscovery).values({
    channelId,
    dailyScan: true,
    scanTime: "09:00",
    resultLimit: 3,
    eligibleDays: 7,
    retentionDays: 30,
    waitForSearch: false,
    olderFallback: true,
    lockConfirmed: true,
  });

  const now = () => new Date();
  const trends = new TrendService(db(), queue, now);
  const jobs = new JobService(db(), queue, undefined, trends);
  await jobs.start();
  const videos = new VideoService(db(), new PipelineService(db(), jobs));
  const budget = () => {
    const reading = {
      at: Date.now(),
      fiveHours: { used: 0, reset: Date.now() + HOUR },
      week: { used: 0, reset: null },
    };
    return Promise.resolve({
      costs: INITIAL_COSTS,
      limits: {
        checkedAt: Date.now(),
        "claude-cli": reading,
        "codex-cli": structuredClone(reading),
      },
      weekShare: 70,
      pausedUntil: null,
    });
  };
  const problems: unknown[] = [];
  const planner = new Planner({
    db: db(),
    clock: () => Date.now(),
    budget,
    videos,
    tell: () => Promise.resolve(true),
    problem: (_, e) => problems.push(e),
  });
  const deps: ServerDeps = {
    db: db(),
    jobs,
    trends,
    planner,
    workerToken: TOKEN,
    claimWaitMs: 0,
    claimPollMs: 50,
  };
  app = buildServer(deps);
  await app.listen({ host: "127.0.0.1", port: 0 });
  url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

  /** The worker takes the waiting search: real handler, replayed CLI. */
  async function scan(scores: number[]) {
    const exec = async () => ({
      code: 0,
      stdout: JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        structured_output: {
          picks: scores.map((score, candidate) => ({
            candidate,
            criteria: Object.fromEntries(
              ["relevance", "momentum", "shortVideo", "verifiability"].map(
                (c) => [c, { score, explanation: "recorded" }],
              ),
            ),
            why: "It fits.",
            angle: "Show it.",
            mark: {
              sensitive: "none",
              reason: "",
              subject: listed[candidate],
              area: "",
              never: [],
            },
          })),
          texts: [],
        },
      }),
      stderr: "",
      timedOut: false,
      durationMs: 10,
    });
    const config = loadConfig(
      { STUDIO_URL: url, WORKER_TOKEN: TOKEN, HEARTBEAT_MS: "200" },
      tmpdir(),
    );
    const worker = new Worker(
      config,
      new StudioClient(config.studioUrl, config.workerToken),
      createHandlers(
        { "claude-cli": new ClaudeCliRunner(exec) },
        undefined,
        undefined,
        undefined,
        { fetch, now },
      ),
      silentLog,
    );
    expect(await worker.runOnce()).toBe("completed");
    // Rows are dated by the database's own clock; put them on the test's.
    const scans = await db()
      .select()
      .from(trendScan)
      .orderBy(asc(trendScan.createdAt));
    const newest = scans.at(-1)!;
    expect(newest.status).toBe("done");
    await db()
      .update(trendScan)
      .set({ createdAt: now() })
      .where(eq(trendScan.id, newest.id));
    await db()
      .update(trendTopic)
      .set({ createdAt: now() })
      .where(eq(trendTopic.scanId, newest.id));
  }
  const topic = async (name: string) =>
    (
      await db()
        .select()
        .from(trendTopic)
        .where(eq(trendTopic.title, `${name} explained`))
    )[0]!;
  const selected = async () => {
    const its = (await selectionsIn(db(), channelId, now())).get(HOUR_AT);
    return its && [its.title, its.state, its.actor];
  };

  // The channel's own daily search, at its hour, once.
  listed = ["amber"];
  expect((await trends.scheduled()).started).toBe(1);
  expect((await trends.scheduled()).started).toBe(0);
  await scan([80]);
  expect((await topic("amber")).scoring?.criteria.relevance.score).toBe(80);
  expect((await topic("amber")).score).toBe(80);
  await planner.run();
  expect(await selected()).toEqual([
    "amber explained",
    "provisional",
    "autopilot",
  ]);

  // A better one replaces what is only provisional; the seen one is not stored again.
  vi.advanceTimersByTime(MINUTE);
  listed = ["cactus", "amber"];
  await trends.scan(channelId);
  await scan([90]);
  await planner.run();
  expect(await selected()).toEqual([
    "cactus explained",
    "provisional",
    "autopilot",
  ]);
  expect(await db().$count(trendTopic)).toBe(2);

  // What the owner locked stays, whatever a later search finds.
  const cactus = await topic("cactus");
  const seen = await db().query.autopilotDecision.findMany();
  const mine = seen
    .filter(
      (d) =>
        d.hour?.getTime() === HOUR_AT &&
        !["topic_asked", "topic_planned", "topic_unplanned"].includes(d.kind),
    )
    .sort((a, b) => a.id - b.id);
  await planner.pick(channelId, {
    hour: new Date(HOUR_AT).toISOString(),
    decision: mine.at(-1)?.id ?? null,
    title: cactus.title,
    topicId: cactus.id,
    state: "locked",
  });
  vi.advanceTimersByTime(MINUTE);
  listed = ["dolphin"];
  await trends.scan(channelId);
  await scan([99]);
  await planner.run();
  expect(await selected()).toEqual(["cactus explained", "locked", "owner"]);

  // Its making time comes: one video, from the topic's page.
  let made: (typeof video.$inferSelect)[] = [];
  while (made.length === 0 && Date.now() < HOUR_AT) {
    vi.advanceTimersByTime(HOUR);
    await planner.run();
    made = await db().select().from(video);
  }
  await planner.run();
  expect(await db().$count(video)).toBe(1);
  const [film] = await db().select().from(video);
  expect(film!.topic).toEqual({
    type: "url",
    url: "https://example.org/cactus",
  });
  expect((await topic("cactus")).status).toBe("used");
  expect(problems).toEqual([]);

  // Production is done: the film and its texts, then the posts at the hour.
  const videoAssetId = await world.film(film!.id);
  const words = {
    coverTitle: "One",
    posts: {
      instagram: { caption: "Cactus" },
      facebook: { text: "Cactus" },
      tiktok: { caption: "Cactus" },
      youtube_shorts: { title: "Cactus", description: "Cactus" },
    },
    hashtags: ["#git", "#devtips", "#terminal"],
    ctaKeyword: null,
    coverAssetId: videoAssetId,
    zipAssetId: videoAssetId,
  };
  const output: Record<string, object> = {
    final: { durationMs: 40_000, videoAssetId },
    publish_pack: words,
  };
  await db().delete(step).where(eq(step.videoId, film!.id));
  await db()
    .insert(step)
    .values(
      STEP_KINDS.map((kind) => ({
        videoId: film!.id,
        kind,
        version: 1,
        status: "approved" as const,
        output: output[kind] ?? null,
      })),
    );
  await finish(film!.id, film!.title);

  // Its mode asks first: finished, but planned, but not approved until the yes.
  const after = (HOUR_AT - AT) / MINUTE;
  expect(await world.row("instagram", film!.id)).toMatchObject({
    state: "planned",
    approvedAt: null,
  });
  expect((await yes(film!.id)).state).not.toBe("waits");
  await run(...[-2, 0, 1, 2, 3, 5, 8, 12].map((m) => after + m));
  for (const platform of ["instagram", "youtube_shorts"] as const)
    expect((await world.row(platform, film!.id))?.postedAt).toBeInstanceOf(
      Date,
    );
  // A Studio that restarts afterwards posts nothing again.
  const before = await world.events();
  await studio.sending.run();
  await world.studio().sending.run();
  expect(await world.events()).toEqual(before);
  expect(before.filter((e) => e === "post_published")).toHaveLength(2);

  const history = await db()
    .select()
    .from(topicHistory)
    .where(eq(topicHistory.topicId, cactus.id))
    .orderBy(topicHistory.id);
  expect(history.map((h) => h.kind)).toEqual(
    expect.arrayContaining([
      "discovered",
      "scored",
      "selection_provisional",
      "selection_locked",
      "video_created",
      "post_planned",
      "post_published",
    ]),
  );
  const used = await new TopicLibrary(db(), now).list(
    TopicLibraryQuery.parse({ channelId, tab: "used" }),
  );
  expect(used.items.map((i) => [i.title, i.video?.id])).toEqual([
    ["cactus explained", film!.id],
  ]);
}, 60_000);
