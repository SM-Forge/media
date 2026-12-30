import { AsyncLocalStorage } from "node:async_hooks";
import type { AutopilotChanges } from "@media/schema";
import { afterAll, beforeAll, beforeEach, vi } from "vitest";
import { INITIAL_COSTS, type Budget } from "../../src/ai-limits/decision.js";
import { Planner } from "../../src/autopilot/planner.js";
import { runMigrations } from "../../src/db/migrate.js";
import {
  account,
  autopilot,
  autopilotChannel,
  autopilotDecision,
  autopilotMark,
  autopilotStart,
  channel,
  channelPosting,
  post,
  settings,
  video,
} from "../../src/db/schema.js";
import { VideoService } from "../../src/index.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { JobService } from "../../src/jobs/service.js";
import { PipelineService } from "../../src/pipeline/service.js";
import { freshDatabase } from "./db.js";
import { channelInput } from "./fixtures.js";

/** Real transactions and queue, a clock the test moves, no worker and no message sent. */
export const hours = [{ days: [1, 2, 3, 4, 5, 6, 7], time: "12:00" }];
export const ideas =
  "amber cactus dolphin ember forest gravel honey island kettle lemon magnet needle ocean planet quartz river sandal tiger walnut zebra".split(
    " ",
  );
export const changes = { ideas, never: [], byHand: true, variety: false };

type Deps = ConstructorParameters<typeof Planner>[0];

export function plannerWorld() {
  let fresh: Awaited<ReturnType<typeof freshDatabase>>;
  let queue: JobQueue;
  const acting = new AsyncLocalStorage<true>();
  const world = {
    now: 0,
    /** Percent of the five hours of both AIs. */
    used: 0,
    videos: undefined as unknown as VideoService,
    messages: [] as string[],
    problems: [] as string[],
    db: () => fresh.database.db,
    pool: () => fresh.database.pool,
    budget(): Budget {
      const reading = {
        at: world.now,
        fiveHours: { used: world.used, reset: world.now + 3600000 },
        week: { used: 0, reset: null },
      };
      return {
        costs: INITIAL_COSTS,
        limits: {
          checkedAt: world.now,
          "claude-cli": reading,
          "codex-cli": structuredClone(reading),
        },
        weekShare: 70,
        pausedUntil: null,
      };
    },
    planner: (over: Partial<Deps> = {}) =>
      new Planner({
        db: world.db(),
        clock: () => world.now,
        budget: async () => world.budget(),
        videos: world.videos,
        tell: async (text) => {
          world.messages.push(text);
          return true;
        },
        problem: (_, e, what) =>
          world.problems.push(`${what} ${(e as Error).message}`),
        ...over,
      }),
    async add(
      slug: string,
      timeZone = "UTC",
      over: AutopilotChanges = {},
      id?: string,
    ) {
      const [row] = await world
        .db()
        .insert(channel)
        .values({ ...channelInput(slug), name: slug, id })
        .returning();
      const channelId = row!.id;
      await world
        .db()
        .insert(channelPosting)
        .values({ channelId, hours, timeZone });
      await world
        .db()
        .insert(autopilotChannel)
        .values({ channelId, on: true, changes: { ...changes, ...over } });
      await world
        .db()
        .insert(autopilotMark)
        .values(
          ideas.map((text) => ({
            channelId,
            text,
            mark: {
              subject: text,
              area: "",
              sensitive: "none" as const,
              asked: [],
              never: [],
              reason: "",
            },
          })),
        );
      return channelId;
    },
    async connect(channelId: string) {
      const at = new Date(world.now);
      await world.db().insert(account).values({
        channelId,
        platform: "instagram",
        externalId: channelId,
        name: "test",
        sealed: "fixture",
        connectedAt: at,
        checkedAt: at,
      });
    },
    /** A finished video of the owner, planned by hand. */
    async byHand(channelId: string, plannedAt: Date) {
      const [v] = await world
        .db()
        .insert(video)
        .values({
          channelId,
          status: "done",
          title: "Manual",
          topic: { type: "text", text: "By hand" },
        })
        .returning();
      await world.db().insert(post).values({
        videoId: v!.id,
        channelId,
        platform: "instagram",
        plannedAt,
        state: "planned",
      });
      return v!.id;
    },
    /**
     * The services of the owner's pages read the real clock: here, the test's.
     * Only what they do sees it, not the timers of the queue meanwhile.
     */
    async owner<T>(act: () => Promise<T>): Promise<T> {
      const real = Date.now;
      const clock = vi
        .spyOn(Date, "now")
        .mockImplementation(() => (acting.getStore() ? world.now : real()));
      try {
        return await acting.run(true, act);
      } finally {
        clock.mockRestore();
      }
    },
    /** An hour as the owner sees it now, for an answer about it. */
    async seen(channelId: string, hour: string) {
      const its = (await world.lines()).filter(
        (d) =>
          d.channelId === channelId &&
          d.hour?.getTime() === Date.parse(hour) &&
          !["topic_asked", "topic_planned", "topic_unplanned"].includes(d.kind),
      );
      return { hour, decision: its.at(-1)?.id ?? null };
    },
    starts: () =>
      world.db().select().from(autopilotStart).orderBy(autopilotStart.id),
    lines: () =>
      world.db().select().from(autopilotDecision).orderBy(autopilotDecision.id),
    empty: async () =>
      (await world.lines())
        .filter((d) => d.kind === "hour_empty")
        .map((d) => [
          d.hour!.toISOString().slice(0, 16),
          (d.details as { why: string }).why,
        ]),
  };
  beforeAll(async () => {
    fresh = await freshDatabase();
    await runMigrations(fresh.database);
    queue = new JobQueue(fresh.url);
    const jobs = new JobService(world.db(), queue);
    await jobs.start();
    world.videos = new VideoService(
      world.db(),
      new PipelineService(world.db(), jobs),
    );
  }, 60000);
  afterAll(async () => {
    await queue?.stop();
    await fresh?.drop();
  });
  beforeEach(async () => {
    const db = world.db();
    await db.delete(video);
    await db.delete(channel);
    await db.delete(autopilotStart);
    await db.delete(settings);
    await db.delete(autopilot);
    await db.insert(settings).values({ id: 1 });
    world.messages.length = 0;
    world.problems.length = 0;
    world.now = Date.parse("2027-03-08T21:00:00Z");
    world.used = 0;
  });
  return world;
}
