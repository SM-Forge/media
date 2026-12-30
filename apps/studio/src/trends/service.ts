import {
  TrendScanInput,
  TrendScanOutput,
  type Actor,
  type ChannelTopic,
  type ChannelTopics,
  type ClaimedJob,
  type EventType,
  type StepFailure,
  type TrendScanStatus,
  type TrendScanSummary,
  type TopicVideo,
  type Video,
} from "@media/schema";
import { direct, type Report } from "../jobs/report.js";
import { and, asc, desc, eq, gte, inArray, isNull, ne, or } from "drizzle-orm";
import { readStops } from "../autopilot/stop.js";
import { recordEvent } from "../activity/events.js";
import { ACTIVE_SCAN, endRun, startRun } from "../activity/runs.js";
import { storeMarks, toMark } from "../autopilot/topics.js";
import { recordTopicHistory } from "./history.js";
import type { Db } from "../db/client.js";
import { channel, trendScan, trendTopic, video } from "../db/schema.js";
import {
  MAX_EXCLUDE_KEYS,
  PAST_TITLES,
  SUGGESTION_MEMORY_DAYS,
  freshTopics,
  videoKeys,
  videoTitle,
} from "../domain/index.js";
import {
  CANCELLED,
  ConflictError,
  NotFoundError,
  RejectedError,
} from "../errors.js";
import type { Tx } from "../pipeline/steps.js";
import { notInSample } from "../samples/guard.js";
import type { VideoService } from "../videos/service.js";

type ScanRow = typeof trendScan.$inferSelect;
type TopicRow = typeof trendTopic.$inferSelect;

export type ScanResult =
  | { status: "recorded"; scanStatus: TrendScanStatus }
  /** The scan already moved on (a duplicate report, or a finished scan): nothing changed. */
  | { status: "ignored" };

export interface ScanQueue {
  send(payload: { scanId: string }, kind: "trend_scan"): Promise<string>;
  cancel(jobId: string): Promise<void>;
}

const toSummary = (row: ScanRow): TrendScanSummary => ({
  id: row.id,
  channelId: row.channelId,
  date: row.date,
  status: row.status,
  candidates: row.candidates,
  sources: row.sources,
  failure: row.failure ?? null,
  createdAt: row.createdAt.toISOString(),
  completedAt: row.completedAt?.toISOString() ?? null,
});

const toTopic = (row: TopicRow): ChannelTopic => ({
  id: row.id,
  scanId: row.scanId,
  rank: row.rank,
  source: row.source,
  title: row.title,
  url: row.url,
  signal: row.signal,
  publishedAt: row.publishedAt?.toISOString() ?? null,
  score: row.score,
  why: row.why,
  angle: row.angle,
  status: row.status,
  videoId: row.videoId,
  ...(row.summary !== null && { summary: row.summary }),
  ...(row.scoring && { scoring: row.scoring }),
});

/**
 * Trend discovery in the Studio (PRD FR-TP-2): it starts scans (daily and on
 * demand), hands them to the worker through the job queue, and keeps the
 * scored topics. A topic is never offered twice: each scan excludes the
 * channel's past videos and its suggestions of the last 30 days, and the
 * result is checked again when it comes back.
 */
export class TrendService {
  constructor(
    private readonly db: Db,
    private readonly queue: ScanQueue,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** The day a scan started now is for (UTC). */
  today(): string {
    return this.now().toISOString().slice(0, 10);
  }

  /** Starts a scan of the channel; refused while another one is unfinished. */
  async scan(
    channelId: string,
    actor: Actor = "owner",
  ): Promise<TrendScanSummary> {
    const row = await this.db.transaction(async (tx) => {
      const [c] = await tx
        .select()
        .from(channel)
        .where(eq(channel.id, channelId))
        .for("update");
      if (!c) throw new NotFoundError(`unknown channel ${channelId}`);
      notInSample(c);
      if (c.archivedAt)
        throw new ConflictError("the channel is archived: restore it first");
      // The daily search rests under a Stop; the owner's own never does. A pause
      // of the Autopilot does not hold it: it is a setting of the channel, also
      // of one run by hand, and starts no video (ADR-M25).
      if (actor !== "owner") {
        const stops = await readStops(tx, channelId);
        if (stops.all || stops.channel)
          throw new ConflictError("the channel is stopped");
      }
      if (c.topicSources.length === 0)
        throw new ConflictError(
          "the channel has no topic sources: add one in its settings",
        );
      const [active] = await tx
        .select({ id: trendScan.id })
        .from(trendScan)
        .where(
          and(
            eq(trendScan.channelId, channelId),
            inArray(trendScan.status, ACTIVE_SCAN),
          ),
        );
      if (active)
        throw new ConflictError("a scan of this channel is already running");
      const input = TrendScanInput.parse({
        channel: { name: c.name, language: c.language, brief: c.topicBrief },
        sources: c.topicSources,
        exclude: (await this.seenKeys(tx, channelId)).slice(
          0,
          MAX_EXCLUDE_KEYS,
        ),
        pastTitles: await this.pastTitles(tx, channelId),
        agentOrder: c.agentOrder,
        date: this.today(),
        check: await toMark(tx, channelId, this.now()),
      });
      const [scan] = await tx
        .insert(trendScan)
        .values({ channelId, date: input.date, input })
        .returning();
      await recordEvent(tx, { type: "scan_started", actor, channelId });
      return scan!;
    });
    try {
      await this.queue.send({ scanId: row.id }, "trend_scan");
    } catch (error) {
      await this.db
        .update(trendScan)
        .set({
          status: "failed",
          failure: {
            reason: "error",
            detail: "the job queue refused the scan",
          },
        })
        .where(eq(trendScan.id, row.id));
      throw error;
    }
    return toSummary(row);
  }

  /**
   * The daily run: one scan per live channel with topic sources and no scan
   * for today yet. A channel that cannot be scanned is skipped, never fatal.
   */
  async daily(): Promise<{ started: number; skipped: number }> {
    const date = this.today();
    const channels = await this.db
      .select({ id: channel.id, sources: channel.topicSources })
      .from(channel)
      .where(and(isNull(channel.archivedAt), eq(channel.sample, false)));
    const done = new Set(
      (
        await this.db
          .select({ channelId: trendScan.channelId })
          .from(trendScan)
          .where(eq(trendScan.date, date))
      ).map((r) => r.channelId),
    );
    let started = 0;
    let skipped = 0;
    for (const c of channels) {
      if (c.sources.length === 0 || done.has(c.id)) continue;
      try {
        await this.scan(c.id, "system");
        started += 1;
      } catch {
        skipped += 1;
      }
    }
    return { started, skipped };
  }

  /** queued | running | paused → running; undefined means the job is outdated (drop it). */
  async prepare(
    jobId: string,
    scanId: string,
    attempt: number,
    workerId: string,
  ): Promise<ClaimedJob | undefined> {
    return this.db.transaction(async (tx) => {
      const row = await this.lock(tx, scanId);
      if (!row || !ACTIVE_SCAN.includes(row.status)) return undefined;
      await tx
        .update(trendScan)
        .set({ status: "running" })
        .where(eq(trendScan.id, scanId));
      await startRun(tx, {
        jobId,
        kind: "trend_scan",
        scanId,
        workerId,
        attempt,
      });
      return {
        id: jobId,
        kind: "trend_scan",
        scanId,
        attempt,
        input: row.input,
        ...(row.failure ? { lastFailure: row.failure.detail } : {}),
      };
    });
  }

  /** The worker's result: stored topics, minus anything seen since the scan started. */
  async complete(
    scanId: string,
    body: unknown,
    report: Report = direct,
  ): Promise<ScanResult> {
    const output = TrendScanOutput.safeParse(body);
    if (!output.success)
      throw new RejectedError(
        "output does not match the trend_scan schema",
        output.error.issues,
      );
    return this.db.transaction(async (tx) => {
      const row = await this.lock(tx, scanId);
      return report<ScanResult>(tx, async () => {
        const run = await endRun(tx, { scanId });
        if (!row || row.status !== "running") return { status: "ignored" };
        const { check } = row.input;
        if (check)
          await storeMarks(tx, row.channelId, check, output.data.marks ?? []);
        const seen = new Set(await this.seenKeys(tx, row.channelId));
        const topics = freshTopics(output.data.topics, seen);
        if (topics.length > 0) {
          const found = await tx
            .insert(trendTopic)
            .values(
              topics.map((t) => ({
                scanId,
                channelId: row.channelId,
                rank: t.rank,
                title: t.title,
                url: t.url,
                source: t.source,
                signal: t.signal,
                publishedAt: t.publishedAt ? new Date(t.publishedAt) : null,
                score: t.score,
                why: t.why,
                angle: t.angle,
                keys: t.keys,
                summary: t.summary ?? null,
                scoring: t.scoring ?? null,
                mark:
                  t.mark && check ? { ...t.mark, asked: check.never } : null,
              })),
            )
            .returning();
          for (const t of found) {
            await recordTopicHistory(tx, t.id, {
              kind: "discovered",
              actor: "worker",
              data: { rank: t.rank },
            });
            await recordTopicHistory(tx, t.id, {
              kind: "scored",
              actor: "agent",
              agent: t.scoring?.agent ?? run?.agent,
              data: {
                score: t.score,
                ...(t.scoring && { scoringVersion: t.scoring.version }),
              },
            });
          }
        }
        await tx
          .update(trendScan)
          .set({
            status: "done",
            candidates: output.data.candidates,
            sources: output.data.sources,
            failure: null,
            completedAt: this.now(),
          })
          .where(eq(trendScan.id, scanId));
        await recordEvent(tx, {
          type: "scan_done",
          actor: run?.agent ? "agent" : "worker",
          agent: run?.agent,
          channelId: row.channelId,
          data: { topics: topics.length },
        });
        return { status: "recorded", scanStatus: "done" };
      });
    });
  }

  /** A failed attempt: queued again while retries remain, otherwise failed. */
  failed(
    scanId: string,
    failure: StepFailure,
    retry: boolean,
    report?: Report,
  ): Promise<ScanResult> {
    const status = retry ? "queued" : "failed";
    return this.settle(scanId, status, failure, report);
  }

  /** Every agent hit its usage limit: the scan waits, the queue brings it back at the reset. */
  paused(
    scanId: string,
    failure: StepFailure,
    report?: Report,
  ): Promise<ScanResult> {
    return this.settle(scanId, "paused_usage_limit", failure, report);
  }

  /** FR-PL-10: stops a scan that has not finished; a new one can start at once. */
  async cancel(scanId: string): Promise<TrendScanSummary> {
    const { row, jobId } = await this.db.transaction(async (tx) => {
      const current = await this.lock(tx, scanId);
      if (!current) throw new NotFoundError(`unknown scan ${scanId}`);
      if (!ACTIVE_SCAN.includes(current.status))
        throw new ConflictError(`the scan is ${current.status}`);
      const [updated] = await tx
        .update(trendScan)
        .set({ status: "failed", failure: CANCELLED })
        .where(eq(trendScan.id, scanId))
        .returning();
      const run = await endRun(tx, { scanId });
      await recordEvent(tx, {
        type: "scan_cancelled",
        actor: "owner",
        channelId: current.channelId,
      });
      return { row: updated!, jobId: run?.jobId };
    });
    if (jobId) await this.queue.cancel(jobId);
    return toSummary(row);
  }

  /** The latest scan of the channel and the topics of its latest finished one. */
  async topics(channelId: string): Promise<ChannelTopics> {
    const [c] = await this.db
      .select({ id: channel.id })
      .from(channel)
      .where(eq(channel.id, channelId));
    if (!c) throw new NotFoundError(`unknown channel ${channelId}`);
    const [latest] = await this.db
      .select()
      .from(trendScan)
      .where(eq(trendScan.channelId, channelId))
      .orderBy(desc(trendScan.createdAt))
      .limit(1);
    const [lastDone] = await this.db
      .select({ id: trendScan.id, date: trendScan.date })
      .from(trendScan)
      .where(
        and(eq(trendScan.channelId, channelId), eq(trendScan.status, "done")),
      )
      .orderBy(desc(trendScan.createdAt))
      .limit(1);
    const topics = lastDone
      ? await this.db
          .select()
          .from(trendTopic)
          .where(eq(trendTopic.scanId, lastDone.id))
          .orderBy(asc(trendTopic.rank))
      : [];
    return {
      latest: latest ? toSummary(latest) : null,
      topics: topics.map(toTopic),
      topicsDate: lastDone?.date ?? null,
    };
  }

  /** "Not this one": the topic is kept, with all its evidence, and not offered. */
  async dismiss(topicId: string): Promise<ChannelTopic> {
    return this.db.transaction(async (tx) => {
      // Held, so a video that takes the topic now is not overwritten.
      const [row] = await tx
        .select()
        .from(trendTopic)
        .where(eq(trendTopic.id, topicId))
        .for("update");
      if (!row) throw new NotFoundError(`unknown topic ${topicId}`);
      if (row.status === "used")
        throw new ConflictError("a video was already made from this topic");
      if (row.status === "dismissed") return toTopic(row);
      const [updated] = await tx
        .update(trendTopic)
        .set({ status: "dismissed" })
        .where(eq(trendTopic.id, topicId))
        .returning();
      await recordEvent(tx, {
        type: "topic_dismissed",
        actor: "owner",
        channelId: row.channelId,
        topicId,
      });
      return toTopic(updated!);
    });
  }

  /** Takes a dismissal back: the topic waits for the owner again. */
  async restore(topicId: string): Promise<ChannelTopic> {
    return this.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(trendTopic)
        .set({ status: "new" })
        .where(
          and(eq(trendTopic.id, topicId), eq(trendTopic.status, "dismissed")),
        )
        .returning();
      if (updated) {
        await recordEvent(tx, {
          type: "topic_restored",
          actor: "owner",
          channelId: updated.channelId,
          topicId,
        });
        return toTopic(updated);
      }
      const [row] = await tx
        .select()
        .from(trendTopic)
        .where(eq(trendTopic.id, topicId));
      if (!row) throw new NotFoundError(`unknown topic ${topicId}`);
      if (row.status === "used")
        throw new ConflictError("a video was already made from this topic");
      return toTopic(row);
    });
  }

  /**
   * Starts a video on the topic's page (a URL topic, FR-TP-1), now or at its
   * hour, and marks the topic used. The topic is taken first, in one statement,
   * so of two requests only one makes a video.
   */
  async makeVideo(
    topicId: string,
    videos: VideoService,
    input: TopicVideo = {},
  ): Promise<Video> {
    const [row] = await this.db
      .select()
      .from(trendTopic)
      .where(eq(trendTopic.id, topicId));
    if (!row) throw new NotFoundError(`unknown topic ${topicId}`);
    const taken = await this.db
      .update(trendTopic)
      .set({ status: "used" })
      .where(and(eq(trendTopic.id, topicId), ne(trendTopic.status, "used")))
      .returning({ id: trendTopic.id });
    if (taken.length === 0)
      throw new ConflictError("a video was already made from this topic");
    try {
      return await videos.create(
        {
          channelId: row.channelId,
          title: input.title ?? videoTitle(row.title),
          topic: { type: "url", url: row.url },
          ...(input.startAt && { startAt: input.startAt }),
        },
        topicId,
      );
    } catch (error) {
      // No video: the topic is as it was.
      await this.db
        .update(trendTopic)
        .set({ status: row.status })
        .where(eq(trendTopic.id, topicId));
      throw error;
    }
  }

  private async settle(
    scanId: string,
    status: TrendScanStatus,
    failure: StepFailure,
    report: Report = direct,
  ): Promise<ScanResult> {
    return this.db.transaction(async (tx) => {
      const row = await this.lock(tx, scanId);
      return report<ScanResult>(tx, async () => {
        await endRun(tx, { scanId });
        if (!row || row.status !== "running") return { status: "ignored" };
        await tx
          .update(trendScan)
          .set({ status, failure })
          .where(eq(trendScan.id, scanId));
        const type: Partial<Record<TrendScanStatus, EventType>> = {
          failed: "scan_failed",
          paused_usage_limit: "scan_paused",
        };
        await recordEvent(tx, {
          type: type[status] ?? "attempt_failed",
          actor: "worker",
          channelId: row.channelId,
          data: { reason: failure.reason, cause: failure.cause },
        });
        return { status: "recorded", scanStatus: status };
      });
    });
  }

  private async lock(tx: Tx, scanId: string): Promise<ScanRow | undefined> {
    const [row] = await tx
      .select()
      .from(trendScan)
      .where(eq(trendScan.id, scanId))
      .for("update");
    return row;
  }

  /** Keys of the channel's videos and of its suggestions of the last 30 days. */
  private async seenKeys(tx: Tx, channelId: string): Promise<string[]> {
    const videos = await tx
      .select({ title: video.title, topic: video.topic })
      .from(video)
      .where(eq(video.channelId, channelId))
      .orderBy(desc(video.createdAt));
    const since = new Date(
      this.now().getTime() - SUGGESTION_MEMORY_DAYS * 86_400_000,
    );
    const suggested = await tx
      .select({ keys: trendTopic.keys })
      .from(trendTopic)
      .where(
        and(
          eq(trendTopic.channelId, channelId),
          or(eq(trendTopic.status, "used"), gte(trendTopic.createdAt, since)),
        ),
      );
    return [
      ...new Set([
        ...videos.flatMap(videoKeys),
        ...suggested.flatMap((s) => s.keys),
      ]),
    ];
  }

  private async pastTitles(tx: Tx, channelId: string): Promise<string[]> {
    const rows = await tx
      .select({ title: video.title })
      .from(video)
      .where(eq(video.channelId, channelId))
      .orderBy(desc(video.createdAt))
      .limit(PAST_TITLES);
    return rows.map((r) => r.title.slice(0, 120));
  }
}
