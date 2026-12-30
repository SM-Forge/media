import {
  TrendScanInput,
  TrendScanOutput,
  type Actor,
  type ChannelTopic,
  type ChannelTopics,
  type ClaimedJob,
  type EventType,
  type StepFailure,
  MAX_TREND_TOPICS,
  type TrendScanStatus,
  type TrendScanSummary,
  type TopicVideo,
  type Video,
} from "@media/schema";
import { direct, type Report } from "../jobs/report.js";
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gte,
  inArray,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { readStops } from "../autopilot/stop.js";
import { recordEvent } from "../activity/events.js";
import { ACTIVE_SCAN, endRun, startRun } from "../activity/runs.js";
import { storeMarks, toMark } from "../autopilot/topics.js";
import { topicVisible } from "./eligibility.js";
import { recordTopicHistory } from "./history.js";
import type { Db } from "../db/client.js";
import {
  channel,
  channelDiscovery,
  channelPosting,
  trendScan,
  trendTopic,
  video,
} from "../db/schema.js";
import {
  MAX_EXCLUDE_KEYS,
  PAST_TITLES,
  SUGGESTION_MEMORY_DAYS,
  dailyCronTime,
  dayIn,
  dueSlot,
  freshTopics,
  videoKeys,
  videoTitle,
  type ScanSlot,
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
import { readRules, rulesOf, searchedFor } from "./schedule.js";

const ARCHIVED =
  "the topic is older than the channel keeps topics; keep them longer to bring it back";

type ScanRow = typeof trendScan.$inferSelect;
type TopicRow = typeof trendTopic.$inferSelect;
type ChannelRow = typeof channel.$inferSelect;

export interface ScanRun {
  started: number;
  /** Held by a Stop or a search that still runs, or at fault: tried again next time. */
  skipped: number;
  faults: unknown[];
}

export type ScanResult =
  | { status: "recorded"; scanStatus: TrendScanStatus }
  /** The scan already moved on (a duplicate report, or a finished scan): nothing changed. */
  | { status: "ignored" };

export interface ScanQueue {
  /** With `tx`, the job is saved with the scan or not at all. */
  send(
    payload: { scanId: string },
    kind: "trend_scan",
    options?: { tx?: Tx },
  ): Promise<string>;
  cancel(jobId: string): Promise<void>;
}

export const toSummary = (row: ScanRow): TrendScanSummary => ({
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

  /** The Studio's day (UTC), for a channel that follows its schedule. */
  today(): string {
    return this.now().toISOString().slice(0, 10);
  }

  /** The owner's scan, now; refused while another one is unfinished. */
  async scan(channelId: string): Promise<TrendScanSummary> {
    const row = await this.db.transaction(async (tx) =>
      this.begin(tx, await this.lockChannel(tx, channelId), "owner"),
    );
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
   * The daily run of the Studio's schedule (`TREND_SCAN_CRON`): one scan per
   * live channel that follows it, has topic sources and no scan for today
   * (UTC) yet. A channel that cannot be scanned is skipped, never fatal.
   */
  async daily(): Promise<{ started: number; skipped: number }> {
    const slot = { day: this.today(), at: this.now() };
    const { started, skipped } = await this.startAll("studio", () => slot);
    return { started, skipped };
  }

  /**
   * At the Studio's start: the daily run it slept through today. Not for
   * channels made since its hour, and only of a plain daily cron, since the
   * last time of any other is not known here.
   */
  async catchUp(cron: string | null): Promise<ScanRun> {
    const time = dailyCronTime(cron);
    const now = this.now();
    const slot = time && dueSlot({ time, timeZone: "UTC" }, now);
    if (!slot) return { started: 0, skipped: 0, faults: [] };
    return this.startAll("studio", (c) =>
      c.createdAt <= slot.at ? slot : undefined,
    );
  }

  /**
   * Every minute: the channels with a schedule of their own (V15-02) whose
   * time has come today, on the clock of their posting zone, and that were not
   * searched since. So a restart or a Stop only makes the day's search later.
   */
  scheduled(): Promise<ScanRun> {
    return this.startAll("channel", (c) =>
      c.rules.dailyScan ? dueSlot(c.rules, this.now()) : undefined,
    );
  }

  private async startAll(
    follows: "studio" | "channel",
    slotOf: (c: {
      createdAt: Date;
      rules: ReturnType<typeof rulesOf>;
    }) => ScanSlot | undefined,
  ): Promise<ScanRun> {
    const channels = await this.db
      .select({
        id: channel.id,
        sources: channel.topicSources,
        createdAt: channel.createdAt,
        saved: channelDiscovery,
        timeZone: channelPosting.timeZone,
      })
      .from(channel)
      .leftJoin(channelDiscovery, eq(channelDiscovery.channelId, channel.id))
      .leftJoin(channelPosting, eq(channelPosting.channelId, channel.id))
      .where(and(isNull(channel.archivedAt), eq(channel.sample, false)));
    const run: ScanRun = { started: 0, skipped: 0, faults: [] };
    for (const { id, sources, createdAt, saved, timeZone } of channels) {
      const rules = rulesOf(saved, timeZone);
      if (sources.length === 0 || rules.follows !== follows) continue;
      const slot = slotOf({ createdAt, rules });
      if (!slot) continue;
      try {
        if (await searchedFor(this.db, id, slot, this.now())) continue;
        if (await this.startSlot(id, follows, slot)) run.started += 1;
      } catch (error) {
        run.skipped += 1;
        if (!(error instanceof ConflictError)) run.faults.push(error);
      }
    }
    return run;
  }

  /**
   * The scan of one day, begun by the Studio; false when it is no longer its
   * to begin. The channel is locked first, so of two that try only one starts
   * it, and the job is saved with it: a fault leaves nothing, to try again.
   */
  private startSlot(
    channelId: string,
    follows: "studio" | "channel",
    slot: ScanSlot,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const c = await this.lockChannel(tx, channelId);
      const rules = await readRules(tx, channelId);
      // The owner may have changed the schedule, or searched, a moment ago.
      if (
        rules.follows !== follows ||
        (follows === "channel" &&
          (!rules.dailyScan ||
            dueSlot(rules, this.now())?.at.getTime() !== slot.at.getTime())) ||
        (await searchedFor(tx, channelId, slot, this.now()))
      )
        return false;
      const row = await this.begin(tx, c, "system", slot.day);
      await this.queue.send({ scanId: row.id }, "trend_scan", { tx });
      return true;
    });
  }

  private async lockChannel(tx: Tx, channelId: string): Promise<ChannelRow> {
    const [c] = await tx
      .select()
      .from(channel)
      .where(eq(channel.id, channelId))
      .for("update");
    if (!c) throw new NotFoundError(`unknown channel ${channelId}`);
    return c;
  }

  /** Writes the scan down, its job not yet; the channel is locked. */
  private async begin(
    tx: Tx,
    c: ChannelRow,
    actor: Actor,
    day?: string,
  ): Promise<ScanRow> {
    const channelId = c.id;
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
    const rules = await readRules(tx, channelId);
    const input = TrendScanInput.parse({
      channel: { name: c.name, language: c.language, brief: c.topicBrief },
      sources: c.topicSources,
      exclude: (await this.seenKeys(tx, channelId)).slice(0, MAX_EXCLUDE_KEYS),
      pastTitles: await this.pastTitles(tx, channelId),
      agentOrder: c.agentOrder,
      date:
        day ??
        (rules.follows === "studio"
          ? this.today()
          : dayIn(rules.timeZone, this.now())),
      check: await toMark(tx, channelId, this.now()),
      // Only when it says something: a worker before V15-02 refuses it.
      ...(rules.resultLimit < MAX_TREND_TOPICS && {
        resultLimit: rules.resultLimit,
      }),
    });
    const [scan] = await tx
      .insert(trendScan)
      .values({ channelId, date: input.date, input })
      .returning();
    await recordEvent(tx, { type: "scan_started", actor, channelId });
    return scan!;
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

  /** The latest scan of the channel and the visible topics of its latest finished one. */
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
          .where(
            and(eq(trendTopic.scanId, lastDone.id), topicVisible(this.now())),
          )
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

  /**
   * Takes a dismissal back: the topic waits for the owner again. Only while the
   * channel still keeps it.
   */
  async restore(topicId: string): Promise<ChannelTopic> {
    return this.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(trendTopic)
        .set({ status: "new" })
        .where(
          and(
            eq(trendTopic.id, topicId),
            eq(trendTopic.status, "dismissed"),
            topicVisible(this.now()),
          ),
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
      if (row.status === "dismissed") throw new ConflictError(ARCHIVED);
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
      .select({
        ...getTableColumns(trendTopic),
        visible: sql<boolean>`${topicVisible(this.now())}`,
      })
      .from(trendTopic)
      .where(eq(trendTopic.id, topicId));
    if (!row) throw new NotFoundError(`unknown topic ${topicId}`);
    // Past eligibility the owner may still take it, but not from the archive.
    if (!row.visible) throw new ConflictError(ARCHIVED);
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
