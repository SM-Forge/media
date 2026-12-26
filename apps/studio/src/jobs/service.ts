import {
  CompleteRequest,
  FailRequest,
  StepJobKind,
  type AgentId,
  type ClaimedJob,
  type FailCause,
  type JobPayload,
  type JobProgress,
  type StepFailure,
  type StepJobPayload,
  type StyleRunStatus,
  type TrendScanStatus,
  type VoiceTakeStatus,
  type WorkerInfo,
} from "@media/schema";
import { eq } from "drizzle-orm";
import { recordEvent, type NewEvent } from "../activity/events.js";
import {
  endRun,
  runSeen,
  startRun,
  workerId,
  workerSeen,
} from "../activity/runs.js";
import type { Db } from "../db/client.js";
import { NotFoundError, RejectedError } from "../errors.js";
import type { AssetOwner, AssetService } from "../storage/assets.js";
import { channel, step, video } from "../db/schema.js";
import {
  hasJob,
  retryDecision,
  transition,
  type StepEvent,
} from "../domain/index.js";
import { currentAgents } from "../settings.js";
import { jobOutputSchema, outputAssetIds } from "../pipeline/outputs.js";
import { forWorker } from "../pipeline/drawings.js";
import { inputAtStart } from "../pipeline/recent.js";
import {
  lockStep,
  markDownstreamStale,
  modeFor,
  type StepRow,
} from "../pipeline/steps.js";
import type {
  PipelineEvent,
  PipelineListener,
} from "../notify/notifications.js";
import type { StyleService } from "../styles/service.js";
import type { TrendService } from "../trends/service.js";
import type { VoiceService } from "../voices/service.js";
import type { JobQueue, QueuedJob } from "./queue.js";

export type CompleteResult =
  | { status: "completed"; stepStatus: StepRow["status"] }
  | { status: "completed"; scanStatus: TrendScanStatus }
  | { status: "completed"; takeStatus: VoiceTakeStatus }
  | { status: "completed"; styleStatus: StyleRunStatus }
  /** The step already moved on (a duplicate complete, or a newer version): nothing changed. */
  | { status: "ignored" };

export type FailResult =
  | { status: "recorded"; stepStatus: StepRow["status"] }
  | { status: "recorded"; scanStatus: TrendScanStatus }
  | { status: "recorded"; takeStatus: VoiceTakeStatus }
  | { status: "recorded"; styleStatus: StyleRunStatus }
  | { status: "ignored" };

type Applied =
  | {
      status: "recorded";
      stepStatus: StepRow["status"];
      videoId: string;
      kind: StepRow["kind"];
    }
  | { status: "ignored" };

export interface ClaimOptions {
  /** TRD §4.2: long-poll for up to 30 s. */
  waitMs: number;
  pollMs: number;
  signal?: AbortSignal | undefined;
  /** What the worker says it is; a worker from before v1.2 says nothing. */
  worker?: WorkerInfo | undefined;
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
  private approved: ((videoId: string) => Promise<void>) | undefined;
  private listeners: PipelineListener[] = [];

  constructor(
    private readonly db: Db,
    private readonly queue: JobQueue,
    private readonly assets?: AssetService,
    /** Trend scans (FR-TP-2) share the queue; their state lives in TrendService. */
    private readonly trends?: TrendService,
    /** And so do the test takes of the Voice Lab (FR-VO-7), in VoiceService. */
    private readonly voices?: VoiceService,
    /** And the STYLE.md written from reference videos (FR-CH-5), in StyleService. */
    private readonly styles?: StyleService,
  ) {}

  /** Called after a job's result is approved with no gate (auto mode), to move the video on. */
  onApproved(listener: (videoId: string) => Promise<void>): void {
    this.approved = listener;
  }

  /** Pipeline events for the owner (FR-NT-1): gates, done videos, final failures, usage limits. */
  onEvent(listener: PipelineListener): void {
    this.listeners.push(listener);
  }

  /** Tells every listener; a listener never throws into the pipeline. */
  emit(event: PipelineEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Notifications are best effort.
      }
    }
  }

  async start(): Promise<void> {
    await this.queue.start();
    await this.queue.onFailed((payload) => this.retriesExhausted(payload));
  }

  /** pending → running, and a job in the queue. */
  async enqueueStep(stepId: string): Promise<void> {
    const { kind, ...payload } = await this.db.transaction(async (tx) => {
      const row = await lockStep(tx, stepId);
      if (!hasJob(row.kind))
        throw new RejectedError(`step kind ${row.kind} has no job`);
      const next = transition(row.status, { type: "queued" });
      await tx.update(step).set({ status: next.to }).where(eq(step.id, row.id));
      return {
        kind: StepJobKind.parse(row.kind),
        stepId: row.id,
        stepVersion: row.version,
      };
    });
    await this.queue.send(payload, kind);
  }

  /** Waits up to `waitMs` for a job whose step is still current. */
  async claim({
    waitMs,
    pollMs,
    signal,
    worker,
  }: ClaimOptions): Promise<ClaimedJob | undefined> {
    await workerSeen(this.db, worker);
    const by = workerId(worker);
    const deadline = Date.now() + waitMs;
    for (;;) {
      const job = await this.queue.fetch();
      if (job) {
        const attempt = job.retryCount + 1;
        const claimed = await this.take(job, attempt, by);
        if (claimed)
          return {
            ...forWorker(claimed, worker),
            agents: await currentAgents(this.db),
          };
        await this.queue.complete(job.id); // outdated: drop it
        continue;
      }
      if (signal?.aborted || Date.now() + pollMs > deadline) return undefined;
      await sleep(pollMs, signal);
    }
  }

  /** Marks what the job is about as running; undefined when it is outdated. */
  private async take({ id, data }: QueuedJob, attempt: number, by: string) {
    if ("scanId" in data)
      return this.trends?.prepare(id, data.scanId, attempt, by);
    if ("takeId" in data)
      return this.voices?.prepare(id, data.takeId, attempt, by);
    if ("styleRunId" in data)
      return this.styles?.prepare(id, data.styleRunId, attempt, by);
    return this.prepare(id, data, attempt, by);
  }

  /** False when the job is no longer the worker's: taken back, or cancelled by the owner. */
  async heartbeat(jobId: string, progress?: JobProgress): Promise<boolean> {
    const active = await this.queue.touch(jobId);
    if (active) await runSeen(this.db, jobId, progress);
    return active;
  }

  /** The worker stops at its next heartbeat; the caller has already settled the step or the scan. */
  async stop(jobId: string): Promise<void> {
    await this.queue.cancel(jobId);
  }

  async complete(jobId: string, body: unknown): Promise<CompleteResult> {
    const request = CompleteRequest.safeParse(body);
    if (!request.success)
      throw new RejectedError("invalid completion", request.error.issues);
    const payload = await this.payload(jobId);
    if ("scanId" in payload)
      return this.completeScan(jobId, payload.scanId, request.data);
    if ("styleRunId" in payload)
      return this.completeStyle(jobId, payload.styleRunId, request.data);
    if (!this.assets && request.data.assetIds.length > 0)
      throw new RejectedError("object storage is not configured");
    await this.assets?.verify(request.data.assetIds);
    if ("takeId" in payload)
      return this.completeTake(jobId, payload.takeId, request.data);
    const { stepId, stepVersion } = payload;
    const result = await this.db.transaction(async (tx) => {
      const row = await lockStep(tx, stepId);
      const run = await endRun(tx, { stepId });
      if (row.version !== stepVersion || row.status !== "running")
        return { status: "ignored" } as const;
      const output = jobOutputSchema(row.kind, row.input).safeParse(
        request.data.output,
      );
      if (!output.success)
        throw new RejectedError(
          `output does not match the ${row.kind} schema`,
          output.error.issues,
        );
      const foreign = outputAssetIds(output.data).filter(
        (id) => !request.data.assetIds.includes(id),
      );
      if (foreign.length > 0)
        throw new RejectedError(
          `the output names assets the job did not upload: ${foreign.join(", ")}`,
        );
      const mode = await modeFor(tx, row);
      const next = transition(row.status, { type: "completed", mode });
      await tx
        .update(step)
        .set({ status: next.to, output: output.data, failure: null })
        .where(eq(step.id, row.id));
      if (next.staleDownstream) await markDownstreamStale(tx, row);
      const agent = run?.agent;
      await recordEvent(tx, {
        ...of(row),
        agent,
        ...(next.to === "approved"
          ? { type: "step_auto_approved", actor: "system" }
          : { type: "gate_opened", actor: agent ? "agent" : "worker" }),
      });
      return {
        status: "completed",
        stepStatus: next.to,
        videoId: row.videoId,
        kind: row.kind,
      } as const;
    });
    await this.queue.complete(jobId);
    if (result.status === "ignored") return result;
    if (result.stepStatus === "waiting_owner")
      this.emit({ type: "gate", videoId: result.videoId, kind: result.kind });
    if (result.stepStatus === "approved") await this.approved?.(result.videoId);
    return { status: "completed", stepStatus: result.stepStatus };
  }

  async fail(jobId: string, body: unknown): Promise<FailResult> {
    const request = FailRequest.safeParse(body);
    if (!request.success)
      throw new RejectedError("invalid failure", request.error.issues);
    const { reason, retryAt } = request.data;
    const failure = failureOf(request.data);
    const job = await this.queue.getJob(jobId);
    if (!job) throw new NotFoundError(`unknown job ${jobId}`);
    if ("scanId" in job.data)
      return this.failAgentJob(
        job,
        this.scans(),
        job.data.scanId,
        request.data,
      );
    if ("styleRunId" in job.data)
      return this.failAgentJob(
        job,
        this.guides(),
        job.data.styleRunId,
        request.data,
      );
    if ("takeId" in job.data)
      return this.failTake(job, job.data.takeId, failure);
    const { stepId, stepVersion } = job.data;

    if (reason === "usage_limit") {
      // Every agent is limited: pause, and come back once the limit resets (TRD §6). No retry is used up.
      const result = await this.apply(
        stepId,
        stepVersion,
        { type: "usage_limited" },
        failure,
        () => ({ type: "usage_limit", actor: "worker", data: { retryAt } }),
      );
      await this.queue.complete(jobId);
      if (result.status === "recorded") {
        await this.queue.send(
          { stepId, stepVersion },
          StepJobKind.parse(result.kind),
          new Date(retryAt!),
        );
        this.emit({
          type: "usage_limit",
          videoId: result.videoId,
          kind: result.kind,
          retryAt: retryAt!,
        });
      }
      return recorded(result);
    }
    const attempt = job.retryCount + 1;
    const { cause } = failure;
    const decision = retryDecision(attempt, cause !== undefined);
    const result = await this.apply(
      stepId,
      stepVersion,
      { type: "failed", retry: decision.retry },
      failure,
      (agent) => ({
        type: decision.retry ? "attempt_failed" : "step_failed",
        actor: agent ? "agent" : "worker",
        agent,
        data: { reason, attempt, cause },
      }),
    );
    await this.failJob(jobId, failure);
    this.failedForGood(result, reason, cause);
    return recorded(result);
  }

  /** pg-boss re-queues with backoff while retries remain (same limit as the domain); a lasting failure ends the job. */
  private async failJob(jobId: string, failure: StepFailure): Promise<void> {
    if (failure.cause) await this.queue.complete(jobId);
    else await this.queue.fail(jobId, failure);
  }

  /** A job used up its retries without a worker reporting it (missed heartbeats). */
  async retriesExhausted(payload: JobPayload): Promise<void> {
    if ("scanId" in payload) {
      await this.trends?.failed(payload.scanId, EXPIRED, false);
      return;
    }
    if ("takeId" in payload) {
      await this.voices?.failed(payload.takeId, EXPIRED, false);
      return;
    }
    if ("styleRunId" in payload) {
      await this.styles?.failed(payload.styleRunId, EXPIRED, false);
      return;
    }
    const { stepId, stepVersion } = payload;
    const result = await this.apply(
      stepId,
      stepVersion,
      { type: "failed", retry: false },
      EXPIRED,
      () => ({
        type: "step_failed",
        actor: "system",
        data: { reason: EXPIRED.reason },
      }),
    );
    this.failedForGood(result, "timeout");
  }

  /** FR-NT-1: a step that failed with no retry left. */
  private failedForGood(
    result: Applied,
    reason: string,
    cause?: FailCause,
  ): void {
    if (result.status === "recorded" && result.stepStatus === "failed")
      this.emit({
        type: "failed",
        videoId: result.videoId,
        kind: result.kind,
        reason,
        ...(cause && { cause }),
      });
  }

  private async apply(
    stepId: string,
    stepVersion: number,
    event: StepEvent,
    failure: StepFailure,
    news: (agent: AgentId | null | undefined) => NewEvent,
  ): Promise<Applied> {
    return this.db.transaction(async (tx) => {
      const row = await lockStep(tx, stepId);
      const run = await endRun(tx, { stepId });
      if (row.version !== stepVersion || row.status !== "running")
        return { status: "ignored" } as const;
      const next = transition(row.status, event);
      await tx
        .update(step)
        .set({ status: next.to, failure })
        .where(eq(step.id, row.id));
      await recordEvent(tx, { ...of(row), ...news(run?.agent) });
      return {
        status: "recorded",
        stepStatus: next.to,
        videoId: row.videoId,
        kind: row.kind,
      } as const;
    });
  }

  /** A trend scan's result (FR-TP-2): stored by TrendService; a scan uploads nothing. */
  private async completeScan(
    jobId: string,
    scanId: string,
    request: CompleteRequest,
  ): Promise<CompleteResult> {
    if (request.assetIds.length > 0)
      throw new RejectedError("a trend scan uploads no assets");
    const result = await this.scans().complete(scanId, request.output);
    await this.queue.complete(jobId);
    return result.status === "recorded"
      ? { status: "completed", scanStatus: result.scanStatus }
      : result;
  }

  /** A STYLE.md for the owner to review (FR-CH-5): stored by StyleService. */
  private async completeStyle(
    jobId: string,
    styleRunId: string,
    request: CompleteRequest,
  ): Promise<CompleteResult> {
    if (request.assetIds.length > 0)
      throw new RejectedError("a style job uploads no assets");
    const result = await this.guides().complete(styleRunId, request.output);
    await this.queue.complete(jobId);
    return result.status === "recorded"
      ? { status: "completed", styleStatus: result.styleStatus }
      : result;
  }

  /**
   * An agent's job that is no step: as for steps, a usage limit pauses it
   * until the reset, and other failures use the retries.
   */
  private async failAgentJob(
    job: QueuedJob,
    service: Pick<TrendService | StyleService, "paused" | "failed">,
    id: string,
    request: FailRequest,
  ): Promise<FailResult> {
    const failure = failureOf(request);
    if (request.reason === "usage_limit") {
      const result = await service.paused(id, failure);
      await this.queue.complete(job.id);
      if (result.status === "recorded")
        await this.queue.send(
          job.data,
          "scanId" in job.data ? "trend_scan" : "style",
          new Date(request.retryAt!),
        );
      return result;
    }
    const { retry } = retryDecision(job.retryCount + 1, !!failure.cause);
    const result = await service.failed(id, failure, retry);
    await this.failJob(job.id, failure);
    return result;
  }

  /** A test take's audio (FR-VO-7), kept by VoiceService. */
  private async completeTake(
    jobId: string,
    takeId: string,
    { output, assetIds }: CompleteRequest,
  ): Promise<CompleteResult> {
    const result = await this.lab().complete(takeId, output, assetIds);
    await this.queue.complete(jobId);
    return result.status === "recorded"
      ? { status: "completed", takeStatus: result.takeStatus }
      : result;
  }

  /** No agent speaks a take, so every failure uses the retries. */
  private async failTake(
    job: QueuedJob,
    takeId: string,
    failure: StepFailure,
  ): Promise<FailResult> {
    const { retry } = retryDecision(job.retryCount + 1, !!failure.cause);
    const result = await this.lab().failed(takeId, failure, retry);
    await this.failJob(job.id, failure);
    return result;
  }

  private lab(): VoiceService {
    if (!this.voices)
      throw new RejectedError("the Voice Lab is not enabled on this Studio");
    return this.voices;
  }

  private guides(): StyleService {
    if (!this.styles)
      throw new RejectedError("style jobs are not enabled on this Studio");
    return this.styles;
  }

  private scans(): TrendService {
    if (!this.trends)
      throw new RejectedError("trend scans are not enabled on this Studio");
    return this.trends;
  }

  /** The video and channel of a job, for the assets its worker uploads; a test take has none. */
  async owner(jobId: string): Promise<AssetOwner> {
    const payload = await this.payload(jobId);
    if ("scanId" in payload)
      throw new RejectedError("a trend scan uploads no assets");
    if ("styleRunId" in payload)
      throw new RejectedError("a style job uploads no assets");
    if ("takeId" in payload) return {};
    const { stepId } = payload;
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
    payload: StepJobPayload,
    attempt: number,
    by: string,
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
      const kind = StepJobKind.parse(row.kind);
      const input = await inputAtStart(tx, row);
      if (input !== row.input)
        await tx.update(step).set({ input }).where(eq(step.id, row.id));
      await startRun(tx, {
        jobId,
        kind,
        stepId: row.id,
        workerId: by,
        attempt,
      });
      await recordEvent(tx, {
        ...of(row),
        type: "job_started",
        actor: "worker",
        data: { attempt },
      });
      return {
        id: jobId,
        kind,
        stepId: row.id,
        stepVersion: row.version,
        attempt,
        input,
        ...(row.failure ? { lastFailure: row.failure.detail } : {}),
      };
    });
  }
}

/** The video and the step an event is about. */
const of = (row: StepRow) => ({
  videoId: row.videoId,
  step: { kind: row.kind, version: row.version },
});

/** What a step, a scan, a take or a style run keeps of a report. */
const failureOf = ({ reason, detail, cause }: FailRequest): StepFailure => ({
  reason,
  detail,
  ...(cause && { cause }),
});

/** What a job that expired without any report records. */
const EXPIRED: StepFailure = {
  reason: "timeout",
  detail: "no worker reported a result: the job expired",
};

/** The public shape of a recorded failure. */
function recorded(result: Applied): FailResult {
  return result.status === "recorded"
    ? { status: "recorded", stepStatus: result.stepStatus }
    : result;
}
