import { START_WITHIN_DAYS, type EventData } from "@media/schema";
import {
  and,
  asc,
  eq,
  gt,
  isNotNull,
  isNull,
  lte,
  max,
  not,
  sql,
} from "drizzle-orm";
import { recordEvent } from "../activity/events.js";
import { lastLimit } from "../activity/runs.js";
import {
  ASKED_NOW,
  byHand,
  isHeld,
  lockIfHeld,
  VIDEO_BEGUN,
} from "../autopilot/stop.js";
import type { Db } from "../db/client.js";
import {
  channel,
  channelPosting,
  settings,
  step,
  video,
} from "../db/schema.js";
import {
  ConflictError,
  NotFoundError,
  reasonOf,
  RejectedError,
} from "../errors.js";
import type { PipelineService, Repair } from "./service.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/** The worker keeps the Mac awake from this long before an hour: from the evening on. */
export const AWAKE_BEFORE_MS = DAY_MS / 2;
/** And this long after it, until the first job is there: a start is at most a minute late. */
export const AWAKE_AFTER_MS = 5 * 60 * 1000;

/** As `waitsForItsHour`, for a query. */
const WAITS = and(
  eq(video.status, "in_progress"),
  isNotNull(video.startAt),
  isNull(video.startedAt),
);
/** Nothing runs for an archived channel, nor for a sample. */
const ACTIVE = and(isNull(channel.archivedAt), eq(channel.sample, false));

/** Not under a Stop from after it was set (ADR-M25); its hour is then made up for when that ends. */
const NOT_HELD = not(isHeld(VIDEO_BEGUN));

/** The hour the owner chose, or why it cannot be one. */
export function hourToStart(startAt: string, now = new Date()): Date {
  const hour = new Date(startAt);
  if (hour <= now)
    throw new RejectedError(
      "this time has passed: choose a later one, or start the video now",
    );
  if (hour.getTime() - now.getTime() > START_WITHIN_DAYS * DAY_MS)
    throw new RejectedError(
      `this time is too far away: choose one within the next ${START_WITHIN_DAYS} days`,
    );
  return hour;
}

/**
 * The videos that start at a set hour (FR-PL-12). The hour lives only in the
 * video's row: no job waits in the queue for it, so there is none to lose, to
 * move or to take back. Whoever starts, moves or discards the video changes
 * that row on the condition that it still waits; Postgres lets one at a time
 * do so, and the second finds that it does not wait any more. The start and
 * the first job are one transaction.
 */
export class StartService {
  constructor(
    private readonly db: Db,
    private readonly pipeline: PipelineService,
  ) {}

  /** Starts every video whose hour has come, also long ago; answers as the repair pass does. */
  async due(now = new Date()): Promise<Repair[]> {
    const videos = await this.db
      .select({ id: video.id })
      .from(video)
      .innerJoin(channel, eq(channel.id, video.channelId))
      .leftJoin(channelPosting, eq(channelPosting.channelId, channel.id))
      .leftJoin(settings, eq(settings.id, 1))
      .where(and(WAITS, ACTIVE, NOT_HELD, lte(video.startAt, now)))
      .orderBy(asc(video.startAt), asc(video.createdAt));
    const found: Repair[] = [];
    for (const { id: videoId } of videos)
      try {
        const did = await this.start(videoId, "system", now);
        if (did) found.push({ videoId, ...did });
      } catch (error) {
        // It still waits, so the next pass tries again.
        found.push({ videoId, problem: reasonOf(error) });
      }
    return found;
  }

  /** The owner does not wait for the hour. One that has just started is what they asked for. */
  async now(videoId: string): Promise<void> {
    const [found] = await this.db
      .select({ archivedAt: channel.archivedAt })
      .from(video)
      .innerJoin(channel, eq(channel.id, video.channelId))
      .where(eq(video.id, videoId));
    if (found?.archivedAt)
      throw new ConflictError("the channel is archived: restore it first");
    if (await this.start(videoId, "owner", new Date())) return;
    if ((await this.statusOf(videoId)) !== "in_progress")
      throw await this.refusal(videoId);
  }

  async move(videoId: string, startAt: string): Promise<void> {
    const hour = hourToStart(startAt);
    await this.change(
      videoId,
      { startAt: hour },
      {
        type: "video_start_moved",
        data: { plannedAt: hour.toISOString() },
      },
    );
  }

  /** Nothing was made, so there is no gate to reject it at. */
  async discard(videoId: string): Promise<void> {
    await this.change(
      videoId,
      { status: "rejected" },
      {
        type: "video_rejected",
        step: { kind: "topic", version: 1 },
      },
    );
  }

  /** Undefined when the video does not wait any more, or its hour was moved since. */
  private start(videoId: string, actor: "owner" | "system", now: Date) {
    return this.db.transaction(async (tx) => {
      // A Stop since `due` looked: only the owner starts it now.
      if (actor === "system" && (await lockIfHeld(tx, videoId)))
        return undefined;
      const started = await tx
        .update(video)
        .set({
          startedAt: now,
          ...(actor === "owner" && { byHandAt: ASKED_NOW }),
        })
        .where(
          and(
            eq(video.id, videoId),
            WAITS,
            actor === "system" ? lte(video.startAt, now) : undefined,
          ),
        )
        .returning({ id: video.id });
      if (started.length === 0) {
        // It started before, and may be one that a Stop holds.
        if (actor === "owner") await byHand(tx, videoId);
        return undefined;
      }
      await recordEvent(tx, { type: "video_started", actor, videoId });
      return this.pipeline.advance(tx, videoId);
    });
  }

  private async change(
    videoId: string,
    set: Partial<typeof video.$inferInsert>,
    did: Pick<Parameters<typeof recordEvent>[1], "type" | "step" | "data">,
  ): Promise<void> {
    const changed = await this.db.transaction(async (tx) => {
      const rows = await tx
        .update(video)
        .set(set)
        .where(and(eq(video.id, videoId), WAITS))
        .returning({ id: video.id });
      if (rows.length > 0)
        await recordEvent(tx, { ...did, actor: "owner", videoId });
      return rows.length > 0;
    });
    if (!changed) throw await this.refusal(videoId);
  }

  private async statusOf(videoId: string) {
    const [v] = await this.db
      .select({ status: video.status })
      .from(video)
      .where(eq(video.id, videoId));
    return v?.status;
  }

  private async refusal(videoId: string): Promise<Error> {
    const status = await this.statusOf(videoId);
    if (!status) return new NotFoundError(`unknown video ${videoId}`);
    return new ConflictError(
      status === "in_progress"
        ? "the video has already started"
        : `the video is ${status}`,
    );
  }
}

/**
 * Until when a worker with no job keeps its Mac awake: the last instant of the
 * next `AWAKE_BEFORE_MS` at which something starts by itself, the hour of a video
 * that waits for it, or the end of a usage limit that paused such a video since.
 * A limit that ends later, or that paused any other video, holds nothing.
 */
export async function awakeUntil(
  db: Db,
  now = new Date(),
): Promise<Date | undefined> {
  const [from, to] = [
    new Date(now.getTime() - AWAKE_AFTER_MS),
    new Date(now.getTime() + AWAKE_BEFORE_MS),
  ];
  const [found] = await db
    .select({ hour: max(video.startAt) })
    .from(video)
    .innerJoin(channel, eq(channel.id, video.channelId))
    .leftJoin(channelPosting, eq(channelPosting.channelId, channel.id))
    .leftJoin(settings, eq(settings.id, 1))
    .where(
      and(
        WAITS,
        ACTIVE,
        NOT_HELD,
        gt(video.startAt, from),
        lte(video.startAt, to),
      ),
    );
  // Only the latest version of a step can be paused (state machine). A drawing
  // pauses its storyboard; the pictures made ahead never pause.
  const paused = await db
    .select({
      limit: sql<EventData | null>`(${lastLimit(db, step.videoId, step)})`,
    })
    .from(video)
    .innerJoin(channel, eq(channel.id, video.channelId))
    .innerJoin(step, eq(step.videoId, video.id))
    .leftJoin(channelPosting, eq(channelPosting.channelId, channel.id))
    .leftJoin(settings, eq(settings.id, 1))
    .where(
      and(
        eq(video.status, "in_progress"),
        isNotNull(video.startAt),
        isNotNull(video.startedAt),
        ACTIVE,
        NOT_HELD,
        eq(step.status, "paused_usage_limit"),
      ),
    );
  const resets = paused
    .map(({ limit }) => new Date(limit?.retryAt ?? 0))
    .filter((at) => at > from && at <= to);
  const last = Math.max(
    ...[found?.hour, ...resets].map((at) => at?.getTime() ?? 0),
  );
  return last ? new Date(last + AWAKE_AFTER_MS) : undefined;
}
