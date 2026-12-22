import {
  CompleteRequest,
  FailRequest,
  JobKind,
  STEP_OUTPUTS,
  type ClaimedJob,
  type JobPayload,
  type StepKind,
} from "@media/schema";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { NotFoundError, RejectedError } from "../errors.js";
import type { AssetService } from "../storage/assets.js";
import { channel, settings, step, video } from "../db/schema.js";
import {
  downstreamOf,
  effectiveMode,
  hasJob,
  retryDecision,
  transition,
  type StepEvent,
} from "../domain/index.js";
import type { JobQueue } from "./queue.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type StepRow = typeof step.$inferSelect;

export type CompleteResult =
  | { status: "completed"; stepStatus: StepRow["status"] }
  /** The step already moved on (a duplicate complete, or a newer version): nothing changed. */
  | { status: "ignored" };

export type FailResult =
  { status: "recorded"; stepStatus: StepRow["status"] } | { status: "ignored" };

export interface ClaimOptions {
  /** TRD §4.2: long-poll for up to 30 s. */
  waitMs: number;
  pollMs: number;
  signal?: AbortSignal | undefined;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      resolve();
    });
  });

/**
 * The worker side of the pipeline (TRD §4.2): queue a step, hand jobs out,
 * take results back. Every state change goes through the domain state machine
 * inside one transaction that locks the step row, so a job is idempotent on
 * (stepId, stepVersion): anything for an older version, or a step that has
 * already moved on, is ignored.
 */
export class JobService {
  constructor(
    private readonly db: Db,
    private readonly queue: JobQueue,
    private readonly assets?: AssetService,
  ) {}

  async start(): Promise<void> {
    await this.queue.start();
    await this.queue.onFailed((payload) => this.retriesExhausted(payload));
  }

  /** pending → running, and a job in the queue. */
  async enqueueStep(stepId: string): Promise<void> {
    const payload = await this.db.transaction(async (tx) => {
      const row = await lockStep(tx, stepId);
      if (!hasJob(row.kind))
        throw new RejectedError(`step kind ${row.kind} has no job`);
      const next = transition(row.status, { type: "queued" });
      await tx.update(step).set({ status: next.to }).where(eq(step.id, row.id));
      return { stepId: row.id, stepVersion: row.version };
    });
    await this.queue.send(payload);
  }

  /** Waits up to `waitMs` for a job whose step is still current. */
  async claim({
    waitMs,
    pollMs,
    signal,
  }: ClaimOptions): Promise<ClaimedJob | undefined> {
    const deadline = Date.now() + waitMs;
    for (;;) {
      const job = await this.queue.fetch();
      if (job) {
        const claimed = await this.prepare(
          job.id,
          job.data,
          job.retryCount + 1,
        );
        if (claimed) return claimed;
        await this.queue.complete(job.id); // outdated: drop it
        continue;
      }
      if (signal?.aborted || Date.now() + pollMs > deadline) return undefined;
      await sleep(pollMs, signal);
    }
  }

  async heartbeat(jobId: string): Promise<boolean> {
    return this.queue.touch(jobId);
  }

  async complete(jobId: string, body: unknown): Promise<CompleteResult> {
    const request = CompleteRequest.safeParse(body);
    if (!request.success)
      throw new RejectedError("invalid completion", request.error.issues);
    const { stepId, stepVersion } = await this.payload(jobId);
    if (!this.assets && request.data.assetIds.length > 0)
      throw new RejectedError("object storage is not configured");
    await this.assets?.verify(request.data.assetIds);
    const result = await this.db.transaction(async (tx) => {
      const row = await lockStep(tx, stepId);
      if (row.version !== stepVersion || row.status !== "running")
        return { status: "ignored" } as const;
      const output = STEP_OUTPUTS[row.kind].safeParse(request.data.output);
      if (!output.success)
        throw new RejectedError(
          `output does not match the ${row.kind} schema`,
          output.error.issues,
        );
      const mode = await modeFor(tx, row);
      const next = transition(row.status, { type: "completed", mode });
      await tx
        .update(step)
        .set({ status: next.to, output: output.data })
        .where(eq(step.id, row.id));
      if (next.staleDownstream) await markDownstreamStale(tx, row);
      return { status: "completed", stepStatus: next.to } as const;
    });
    await this.queue.complete(jobId);
    return result;
  }

  async fail(jobId: string, body: unknown): Promise<FailResult> {
    const request = FailRequest.safeParse(body);
    if (!request.success)
      throw new RejectedError("invalid failure", request.error.issues);
    const { reason, detail, retryAt } = request.data;
    const job = await this.queue.getJob(jobId);
    if (!job) throw new NotFoundError(`unknown job ${jobId}`);
    const { stepId, stepVersion } = job.data;

    if (reason === "usage_limit") {
      // Every agent is limited: pause, and come back once the limit resets (TRD §6). No retry is used up.
      const result = await this.apply(stepId, stepVersion, {
        type: "usage_limited",
      });
      await this.queue.complete(jobId);
      if (result.status === "recorded")
        await this.queue.send({ stepId, stepVersion }, new Date(retryAt!));
      return result;
    }
    const decision = retryDecision(job.retryCount + 1);
    const result = await this.apply(stepId, stepVersion, {
      type: "failed",
      retry: decision.retry,
    });
    // pg-boss re-queues with backoff while retries remain (same limit as the domain).
    await this.queue.fail(jobId, { reason, detail });
    return result;
  }

  /** A job used up its retries without a worker reporting it (missed heartbeats). */
  async retriesExhausted({ stepId, stepVersion }: JobPayload): Promise<void> {
    await this.apply(stepId, stepVersion, { type: "failed", retry: false });
  }

  private async apply(
    stepId: string,
    stepVersion: number,
    event: StepEvent,
  ): Promise<FailResult> {
    return this.db.transaction(async (tx) => {
      const row = await lockStep(tx, stepId);
      if (row.version !== stepVersion || row.status !== "running")
        return { status: "ignored" } as const;
      const next = transition(row.status, event);
      await tx.update(step).set({ status: next.to }).where(eq(step.id, row.id));
      return { status: "recorded", stepStatus: next.to } as const;
    });
  }

  /** The video and channel of a job, for the assets its worker uploads. */
  async owner(
    jobId: string,
  ): Promise<{ videoId: string; channelId: string; channelSlug: string }> {
    const { stepId } = await this.payload(jobId);
    const [row] = await this.db
      .select({
        videoId: video.id,
        channelId: channel.id,
        channelSlug: channel.slug,
      })
      .from(step)
      .innerJoin(video, eq(video.id, step.videoId))
      .innerJoin(channel, eq(channel.id, video.channelId))
      .where(eq(step.id, stepId));
    if (!row) throw new NotFoundError(`unknown job ${jobId}`);
    return row;
  }

  private async payload(jobId: string): Promise<JobPayload> {
    const job = await this.queue.getJob(jobId);
    if (!job) throw new NotFoundError(`unknown job ${jobId}`);
    return job.data;
  }

  /** Checks the job's step is current, resuming a usage-limit pause; undefined means drop the job. */
  private async prepare(
    jobId: string,
    payload: JobPayload,
    attempt: number,
  ): Promise<ClaimedJob | undefined> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(step)
        .where(eq(step.id, payload.stepId))
        .for("update");
      if (!row || row.version !== payload.stepVersion) return undefined;
      if (row.status === "paused_usage_limit") {
        const next = transition(row.status, { type: "usage_reset" });
        await tx
          .update(step)
          .set({ status: next.to })
          .where(eq(step.id, row.id));
      } else if (row.status !== "running") return undefined;
      return {
        id: jobId,
        kind: JobKind.parse(row.kind),
        stepId: row.id,
        stepVersion: row.version,
        attempt,
        input: row.input,
      };
    });
  }
}

async function lockStep(tx: Tx, stepId: string): Promise<StepRow> {
  const [row] = await tx
    .select()
    .from(step)
    .where(eq(step.id, stepId))
    .for("update");
  if (!row) throw new RejectedError(`unknown step ${stepId}`);
  return row;
}

/** FR-PL-4, from the settings row, the step and its channel. */
async function modeFor(tx: Tx, row: StepRow) {
  const [s] = await tx
    .select({ globalAuto: settings.globalAuto })
    .from(settings);
  const [c] = await tx
    .select({ defaultModes: channel.defaultModes })
    .from(video)
    .innerJoin(channel, eq(channel.id, video.channelId))
    .where(eq(video.id, row.videoId));
  return effectiveMode({
    globalAuto: s?.globalAuto ?? false,
    stepOverride: row.modeOverride,
    channelDefault: c?.defaultModes[row.kind],
  });
}

/** FR-PL-6: the latest version of every later step goes stale (unless it has not started). */
async function markDownstreamStale(tx: Tx, row: StepRow): Promise<void> {
  for (const kind of downstreamOf(row.kind) as StepKind[]) {
    const [latest] = await tx
      .select()
      .from(step)
      .where(and(eq(step.videoId, row.videoId), eq(step.kind, kind)))
      .orderBy(desc(step.version))
      .limit(1)
      .for("update");
    if (!latest) continue;
    const next = transition(latest.status, { type: "upstream_approved" });
    if (next.to !== latest.status)
      await tx
        .update(step)
        .set({ status: next.to, stale: true })
        .where(eq(step.id, latest.id));
  }
}
