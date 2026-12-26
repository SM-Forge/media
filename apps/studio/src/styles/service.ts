import {
  renderStyleMd,
  STYLE_LIMITS,
  StyleJobInput,
  StyleJobOutput,
  type Channel,
  type ChannelReferences,
  type ClaimedJob,
  type EventData,
  type EventType,
  type Reference,
  type ReferenceCreate,
  type StepFailure,
  type StyleRun,
  type StyleRunStatus,
} from "@media/schema";
import { direct, type Report } from "../jobs/report.js";
import { and, asc, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import { recordEvent, settleStyleNews } from "../activity/events.js";
import { ACTIVE_STYLE, endRun, startRun } from "../activity/runs.js";
import { toChannel, type ChannelRow } from "../channels/row.js";
import type { Db } from "../db/client.js";
import { asset, channel, channelReference, styleRun } from "../db/schema.js";
import {
  CANCELLED,
  ConflictError,
  NotFoundError,
  RejectedError,
} from "../errors.js";
import type { Tx } from "../pipeline/steps.js";
import { notInSample } from "../samples/guard.js";
import type { AssetService } from "../storage/assets.js";
import type { ObjectStore } from "../storage/object-store.js";
import { requireAssets } from "../voices/samples.js";

type RunRow = typeof styleRun.$inferSelect;

export type StyleResult =
  | { status: "recorded"; styleStatus: StyleRunStatus }
  /** The run already moved on (a duplicate report, or the owner stopped it): nothing changed. */
  | { status: "ignored" };

export interface StyleQueue {
  send(payload: { styleRunId: string }, kind: "style"): Promise<string>;
  cancel(jobId: string): Promise<void>;
}

const toRun = (row: RunRow): StyleRun => ({
  id: row.id,
  channelId: row.channelId,
  status: row.status,
  referenceIds: row.input.referenceAssetIds,
  guide: row.guide ?? null,
  failure: row.failure ?? null,
  decision: row.decision ?? null,
  createdAt: row.createdAt.toISOString(),
});

/**
 * STYLE.md from reference videos (PRD FR-CH-5): the references of a channel,
 * which are third-party videos in the private bucket and expire (TRD §9), and
 * the style guides an agent writes from them. A guide changes nothing until
 * the owner has read it and chosen to use it.
 */
export class StyleService {
  constructor(
    private readonly db: Db,
    private readonly queue: StyleQueue,
    private readonly storage: {
      assets?: AssetService | undefined;
      store?: ObjectStore | undefined;
    } = {},
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** The channel's references, oldest first, and its latest guide. */
  async get(channelId: string): Promise<ChannelReferences> {
    const [c] = await this.db
      .select({ id: channel.id })
      .from(channel)
      .where(eq(channel.id, channelId));
    if (!c) throw new NotFoundError(`unknown channel ${channelId}`);
    const [run] = await this.db
      .select()
      .from(styleRun)
      .where(eq(styleRun.channelId, channelId))
      .orderBy(desc(styleRun.createdAt))
      .limit(1);
    return {
      references: await this.references(this.db, channelId),
      run: run ? toRun(run) : null,
    };
  }

  /** Gives the channel a video the owner uploaded, once its bytes are there. */
  async add(
    channelId: string,
    { assetId, name }: ReferenceCreate,
  ): Promise<ChannelReferences> {
    const [file] = await this.db
      .select()
      .from(asset)
      .where(eq(asset.id, assetId));
    if (file?.kind !== "reference" || !file.mime.startsWith("video/"))
      throw new RejectedError("assetId must be an uploaded reference video");
    if (file.bytes > STYLE_LIMITS.referenceBytes)
      throw new RejectedError(
        `a reference video is ${STYLE_LIMITS.referenceBytes / 1e6} MB at most`,
      );
    await requireAssets(this.storage.assets).verify([assetId]);
    await this.db.transaction(async (tx) => {
      const c = await lockChannel(tx, channelId);
      if (file.channelId && file.channelId !== c.id)
        throw new RejectedError("the video belongs to another channel");
      const known = await this.references(tx, channelId);
      const [, max] = STYLE_LIMITS.references;
      if (known.length >= max && !known.some((r) => r.id === assetId))
        throw new ConflictError(
          `the channel has ${max} reference videos already: remove one first`,
        );
      await tx.update(asset).set({ channelId }).where(eq(asset.id, assetId));
      await tx
        .insert(channelReference)
        .values({ assetId, channelId, name, createdAt: this.now() })
        .onConflictDoNothing();
    });
    return this.get(channelId);
  }

  /** Deletes a reference, its video included (an explicit owner action, TRD §9). */
  async remove(id: string): Promise<void> {
    const store = this.storage.store;
    if (!store) requireAssets(undefined);
    const key = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ channelId: channelReference.channelId })
        .from(channelReference)
        .where(eq(channelReference.assetId, id));
      if (!row) throw new NotFoundError(`unknown reference ${id}`);
      await lockChannel(tx, row.channelId);
      const active = await this.active(tx, row.channelId);
      if (active?.input.referenceAssetIds.includes(id))
        throw new ConflictError(
          "a STYLE.md is being written from this video: stop it first",
        );
      const [gone] = await tx
        .delete(asset)
        .where(eq(asset.id, id))
        .returning({ key: asset.objectKey });
      return gone?.key;
    });
    if (key) await store!.remove([key]);
  }

  /** Asks for a STYLE.md from the channel's references; refused while another one is unfinished. */
  async start(channelId: string): Promise<StyleRun> {
    const row = await this.db.transaction(async (tx) => {
      const c = await lockChannel(tx, channelId);
      notInSample(c);
      if (c.archivedAt)
        throw new ConflictError("the channel is archived: restore it first");
      if (await this.active(tx, channelId))
        throw new ConflictError("a STYLE.md is already being written");
      const references = await this.references(tx, channelId);
      const [min] = STYLE_LIMITS.references;
      if (references.length < min)
        throw new ConflictError(
          `STYLE.md needs at least ${min} reference videos; the channel has ${references.length}`,
        );
      const input = StyleJobInput.parse({
        referenceAssetIds: references.map((r) => r.id),
        agentOrder: c.agentOrder,
      });
      // The new one takes the place of one that still waits for the review.
      await tx
        .update(styleRun)
        .set({ decision: "dismissed" })
        .where(
          and(
            eq(styleRun.channelId, channelId),
            eq(styleRun.status, "done"),
            isNull(styleRun.decision),
          ),
        );
      const [run] = await tx
        .insert(styleRun)
        .values({ channelId, input, createdAt: this.now() })
        .returning();
      await settleStyleNews(tx, channelId);
      await recordEvent(tx, {
        type: "style_started",
        actor: "owner",
        channelId,
      });
      return run!;
    });
    try {
      await this.queue.send({ styleRunId: row.id }, "style");
    } catch (error) {
      await this.db.delete(styleRun).where(eq(styleRun.id, row.id));
      throw error;
    }
    return toRun(row);
  }

  /** FR-PL-10: stops a run that has not finished; a new one can start at once. */
  async cancel(id: string): Promise<StyleRun> {
    const { row, jobId } = await this.db.transaction(async (tx) => {
      const current = await this.known(tx, id);
      if (!ACTIVE_STYLE.includes(current.status))
        throw new ConflictError(`the run is ${current.status}`);
      const run = await endRun(tx, { styleRunId: id });
      const updated = await this.change(
        tx,
        current,
        { status: "failed", failure: CANCELLED },
        { type: "style_cancelled", actor: "owner" },
      );
      return { row: updated, jobId: run?.jobId };
    });
    if (jobId) await this.queue.cancel(jobId);
    return toRun(row);
  }

  /** The owner read the guide: from now on it is the channel's STYLE.md. */
  async use(id: string): Promise<Channel> {
    return this.db.transaction(async (tx) => {
      const run = await this.reviewable(tx, id);
      await this.change(
        tx,
        run,
        { decision: "used" },
        { type: "style_used", actor: "owner" },
      );
      const [row] = await tx
        .update(channel)
        .set({
          styleMd: renderStyleMd(
            run.guide!,
            run.input.referenceAssetIds.length,
          ),
        })
        .where(eq(channel.id, run.channelId))
        .returning();
      return toChannel(row!);
    });
  }

  /** The channel keeps the STYLE.md it has. */
  async dismiss(id: string): Promise<StyleRun> {
    return this.db.transaction(async (tx) => {
      const run = await this.reviewable(tx, id);
      return toRun(
        await this.change(
          tx,
          run,
          { decision: "dismissed" },
          { type: "style_dismissed", actor: "owner" },
        ),
      );
    });
  }

  /** queued | running | paused → running; undefined means the job is outdated (drop it). */
  async prepare(
    jobId: string,
    styleRunId: string,
    attempt: number,
    workerId: string,
  ): Promise<ClaimedJob | undefined> {
    return this.db.transaction(async (tx) => {
      const row = await lockRun(tx, styleRunId);
      if (!row || !ACTIVE_STYLE.includes(row.status)) return undefined;
      await tx
        .update(styleRun)
        .set({ status: "running" })
        .where(eq(styleRun.id, styleRunId));
      await startRun(tx, {
        jobId,
        kind: "style",
        styleRunId,
        workerId,
        attempt,
      });
      return {
        id: jobId,
        kind: "style",
        styleRunId,
        attempt,
        input: row.input,
        ...(row.failure ? { lastFailure: row.failure.detail } : {}),
      };
    });
  }

  /** The worker's guide, which now waits for the owner, and what each reference measured. */
  async complete(
    id: string,
    body: unknown,
    report: Report = direct,
  ): Promise<StyleResult> {
    const output = StyleJobOutput.safeParse(body);
    if (!output.success)
      throw new RejectedError(
        "output does not match the style schema",
        output.error.issues,
      );
    const { guide, measures } = output.data;
    return this.db.transaction(async (tx) => {
      const row = await lockRun(tx, id);
      return report<StyleResult>(tx, async () => {
        const run = await endRun(tx, { styleRunId: id });
        if (row?.status !== "running") return { status: "ignored" };
        const ids = row.input.referenceAssetIds;
        if (measures.length !== ids.length)
          throw new RejectedError(
            `the output measures ${measures.length} references of ${ids.length}`,
          );
        for (const [i, assetId] of ids.entries())
          await tx
            .update(channelReference)
            .set({ measures: measures[i]! })
            .where(eq(channelReference.assetId, assetId));
        await this.change(
          tx,
          row,
          { status: "done", guide, failure: null },
          {
            type: "style_ready",
            actor: run?.agent ? "agent" : "worker",
            agent: run?.agent,
          },
        );
        return { status: "recorded", styleStatus: "done" };
      });
    });
  }

  /** A failed attempt: queued again while retries remain, otherwise failed. */
  failed(
    id: string,
    failure: StepFailure,
    retry: boolean,
    report?: Report,
  ): Promise<StyleResult> {
    return retry
      ? this.settle(id, "queued", failure, "style_attempt_failed", report)
      : this.settle(id, "failed", failure, "style_failed", report);
  }

  /** Every agent hit its usage limit: the run waits, the queue brings it back at the reset. */
  paused(
    id: string,
    failure: StepFailure,
    report?: Report,
  ): Promise<StyleResult> {
    const status = "paused_usage_limit";
    return this.settle(id, status, failure, "style_paused", report);
  }

  private async settle(
    id: string,
    status: StyleRunStatus,
    failure: StepFailure,
    type: EventType,
    report: Report = direct,
  ): Promise<StyleResult> {
    return this.db.transaction(async (tx) => {
      const row = await lockRun(tx, id);
      return report<StyleResult>(tx, async () => {
        await endRun(tx, { styleRunId: id });
        if (row?.status !== "running") return { status: "ignored" };
        await this.change(
          tx,
          row,
          { status, failure },
          {
            type,
            actor: "worker",
            data: { reason: failure.reason, cause: failure.cause },
          },
        );
        return { status: "recorded", styleStatus: status };
      });
    });
  }

  /** Changes a run and records what happened, in one transaction. */
  private async change(
    tx: Tx,
    { id, channelId }: RunRow,
    set: Partial<typeof styleRun.$inferInsert>,
    news: {
      type: EventType;
      actor: "owner" | "agent" | "worker";
      agent?: "claude-cli" | "codex-cli" | null | undefined;
      data?: EventData;
    },
  ): Promise<RunRow> {
    const [row] = await tx
      .update(styleRun)
      .set(set)
      .where(eq(styleRun.id, id))
      .returning();
    if (news.actor === "owner") await settleStyleNews(tx, channelId);
    await recordEvent(tx, { ...news, channelId });
    return row!;
  }

  private async known(tx: Tx, id: string): Promise<RunRow> {
    const row = await lockRun(tx, id);
    if (!row) throw new NotFoundError(`unknown style run ${id}`);
    return row;
  }

  /** A finished guide the channel does not use yet. */
  private async reviewable(tx: Tx, id: string): Promise<RunRow> {
    const row = await this.known(tx, id);
    if (row.status !== "done")
      throw new ConflictError("this STYLE.md is not finished");
    if (row.decision)
      throw new ConflictError(`this STYLE.md is already ${row.decision}`);
    return row;
  }

  private async active(tx: Tx, channelId: string): Promise<RunRow | undefined> {
    const [row] = await tx
      .select()
      .from(styleRun)
      .where(
        and(
          eq(styleRun.channelId, channelId),
          inArray(styleRun.status, ACTIVE_STYLE),
        ),
      );
    return row;
  }

  /** Those whose video is still there. */
  private async references(db: Db | Tx, channelId: string) {
    const rows = await db
      .select({
        id: asset.id,
        name: channelReference.name,
        bytes: asset.bytes,
        measures: channelReference.measures,
        expiresAt: asset.expiresAt,
      })
      .from(channelReference)
      .innerJoin(asset, eq(asset.id, channelReference.assetId))
      .where(
        and(
          eq(channelReference.channelId, channelId),
          gt(asset.expiresAt, this.now()),
        ),
      )
      .orderBy(asc(channelReference.createdAt), asc(asset.id));
    return rows.map((r): Reference => ({
      ...r,
      expiresAt: r.expiresAt!.toISOString(),
    }));
  }
}

async function lockChannel(tx: Tx, id: string): Promise<ChannelRow> {
  const [row] = await tx
    .select()
    .from(channel)
    .where(eq(channel.id, id))
    .for("update");
  if (!row) throw new NotFoundError(`unknown channel ${id}`);
  return row;
}

async function lockRun(tx: Tx, id: string): Promise<RunRow | undefined> {
  const [row] = await tx
    .select()
    .from(styleRun)
    .where(eq(styleRun.id, id))
    .for("update");
  return row;
}
