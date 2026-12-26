import {
  CompleteRequest,
  FailRequest,
  StepJobKind,
  type AgentId,
  type ClaimedJob,
  type FailCause,
  type JobPayload,
  type JobProgress,
  type Lane,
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
  resumesAt,
  runSeen,
  startRun,
  workerId,
  workerSeen,
} from "../activity/runs.js";
import type { Db } from "../db/client.js";
import { NotFoundError, reasonOf, RejectedError } from "../errors.js";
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
  findStep,
  lockStep,
  markDownstreamStale,
  modeFor,
  type StepRow,
  type Tx,
} from "../pipeline/steps.js";
import type {
  PipelineEvent,
  PipelineListener,
} from "../notify/notifications.js";
import type { StyleService } from "../styles/service.js";
import type { TrendService } from "../trends/service.js";
import type { VoiceService } from "../voices/service.js";
import { nextJob } from "./lanes.js";
import type { JobQueue, QueuedJob } from "./queue.js";
import { direct, type Report } from "./report.js";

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

/** What moving a video on did: the steps it started, or that the video is done. */
export interface Advanced {
  started: StepRow["kind"][];
  done: boolean;
}

/** A video that stands still, and why its next step could not start. */
export interface Standstill {
  videoId: string;
  problem: string;
}

/** Enough of a step to send its job. */
type JobStep = Pick<StepRow, "id" | "videoId" | "kind" | "version" | "status">;

export interface ClaimOptions {
  /** TRD §4.2: long-poll for up to 30 s. */
  waitMs: number;
  pollMs: number;
  signal?: AbortSignal | undefined;
  /** What the worker says it is; a worker from before v1.2 says nothing. */
  worker?: WorkerInfo | undefined;
  /** The jobs it asks for; without a lane, any job. */
  lane?: Lane | undefined;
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
 * inside one transaction that locks the video and the step, so a job is
 * idempotent on (stepId, stepVersion): anything for an older version, or a
 * step that has already moved on, is ignored. What the change does to the queue
 * is in the same transaction, so a stop at any point leaves both or neither
 * (TRD §6). The owner is told once it has committed.
 */
export class JobService {
  private approved:
    ((tx: Tx, videoId: string) => Promise<Pick<Advanced, "done">>) | undefined;
  private listeners: PipelineListener[] = [];
  private stoodStill: ((found: Standstill) => void) | undefined;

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

  /** Moves the video on, in the transaction that approves a job's result with no gate (auto mode). */
  onApproved(moveOn: NonNullable<JobService["approved"]>): void {
    this.approved = moveOn;
  }

  /** Pipeline events for the owner (FR-NT-1): gates, done videos, final failures, usage limits. */
  onEvent(listener: PipelineListener): void {
    this.listeners.push(listener);
  }

  /** A result was kept, but its video's next step did not start: for the log. */
  onStandstill(listener: (found: Standstill) => void): void {
    this.stoodStill = listener;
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

  /** `startStep` on its own. */
  async enqueueStep(stepId: string): Promise<void> {
    await this.db.transaction((tx) => this.startStep(tx, stepId));
  }

  /** pending → running, and a job in the queue, with what the caller's transaction does. */
  async startStep(tx: Tx, stepId: string): Promise<void> {
    const row = await lockStep(tx, stepId);
    if (!hasJob(row.kind))
      throw new RejectedError(`step kind ${row.kind} has no job`);
    const next = transition(row.status, { type: "queued" });
    await tx.update(step).set({ status: next.to }).where(eq(step.id, row.id));
    await this.sendStep(tx, row);
  }

  /**
   * Sends the job of a step that should have one and has none; false when it
   * has. The caller has locked the video, so nothing else sends it meanwhile.
   */
  async restoreJob(tx: Tx, row: JobStep): Promise<boolean> {
    const payload = { stepId: row.id, stepVersion: row.version };
    if (await this.queue.holds(payload, tx)) return false;
    if (row.status === "pending") {
      await this.startStep(tx, row.id);
      return true;
    }
    await endRun(tx, { stepId: row.id });
    const retryAt =
      row.status === "paused_usage_limit"
        ? await resumesAt(tx, row.videoId, row)
        : null;
    await this.sendStep(tx, row, retryAt ? new Date(retryAt) : undefined);
    return true;
  }

  private async sendStep(
    tx: Tx,
    row: Pick<JobStep, "id" | "kind" | "version">,
    startAfter?: Date,
  ): Promise<void> {
    await this.queue.send(
      { stepId: row.id, stepVersion: row.version },
      StepJobKind.parse(row.kind),
      { startAfter, tx },
    );
  }

  /** Waits up to `waitMs` for a job whose step is still current. */
  async claim({
    waitMs,
    pollMs,
    signal,
    worker,
    lane,
  }: ClaimOptions): Promise<ClaimedJob | undefined> {
    await workerSeen(this.db, worker);
    const by = workerId(worker);
    const deadline = Date.now() + waitMs;
    for (;;) {
      const job = await nextJob(this.db, this.queue, lane, signal);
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
  async heartbeat(
    jobId: string,
    progress?: JobProgress,
    attempt?: number,
  ): Promise<boolean> {
    const active =
      attempt === undefined
        ? await this.queue.touch(jobId)
        : await this.db.transaction(
            async (tx) =>
              (await this.queue.isAttempt(jobId, attempt, tx)) &&
              this.queue.touch(jobId, tx),
          );
    if (active) await runSeen(this.db, jobId, progress, attempt);
    return active;
  }

  /**
   * A worker's report of `attempt`: ignored when the job has moved to another,
   * else `settle`d in the queue with what it changes, in one transaction. A
   * worker that sends no attempt is taken at its word.
   */
  private reportOf(
    jobId: string,
    attempt: number | undefined,
    settle: (tx: Tx, result: { status: string }) => Promise<void>,
  ): Report {
    return async (tx, change) => {
      if (
        attempt !== undefined &&
        !(await this.queue.isAttempt(jobId, attempt, tx))
      )
        return { status: "ignored" };
      const result = await change();
      await settle(tx, result);
      return result;
    };
  }

  /** The worker stops at its next heartbeat; the caller settles the step in the same transaction. */
  async stop(tx: Tx, jobId: string): Promise<void> {
    await this.queue.cancel(jobId, tx);
  }

  async complete(jobId: string, body: unknown): Promise<CompleteResult> {
    const request = CompleteRequest.safeParse(body);
    if (!request.success)
      throw new RejectedError("invalid completion", request.error.issues);
    const payload = await this.payload(jobId);
    const report = this.reportOf(jobId, request.data.attempt, (tx, result) =>
      this.endJob(jobId, tx, result),
    );
    if ("scanId" in payload)
      return this.completeScan(payload.scanId, request.data, report);
    if ("styleRunId" in payload)
      return this.completeStyle(payload.styleRunId, request.data, report);
    if (!this.assets && request.data.assetIds.length > 0)
      throw new RejectedError("object storage is not configured");
    await this.assets?.verify(request.data.assetIds);
    if ("takeId" in payload)
      return this.completeTake(payload.takeId, request.data, report);
    const { stepId, stepVersion } = payload;
    const result = await this.db.transaction(async (tx) =>
      this.accept(tx, stepId, stepVersion, request.data, report),
    );
    if (result.status === "ignored") return result;
    const { stepStatus, videoId, kind, done, problem } = result;
    if (stepStatus === "waiting_owner")
      this.emit({ type: "gate", videoId, kind });
    if (done) this.emit({ type: "done", videoId });
    if (problem) this.stoodStill?.({ videoId, problem });
    return { status: "completed", stepStatus };
  }

  /** Saves a step's result and, when no gate holds it, moves its video on. */
  private async accept(
    tx: Tx,
    stepId: string,
    stepVersion: number,
    request: CompleteRequest,
    report: Report,
  ) {
    const row = await lockStep(tx, stepId);
    return report(tx, () => this.save(tx, row, stepVersion, request));
  }

  private async save(
    tx: Tx,
    row: StepRow,
    stepVersion: number,
    request: CompleteRequest,
  ) {
    const run = await endRun(tx, { stepId: row.id });
    if (row.version !== stepVersion || row.status !== "running")
      return { status: "ignored" } as const;
    const output = jobOutputSchema(row.kind, row.input).safeParse(
      request.output,
    );
    if (!output.success)
      throw new RejectedError(
        `output does not match the ${row.kind} schema`,
        output.error.issues,
      );
    const foreign = outputAssetIds(output.data).filter(
      (id) => !request.assetIds.includes(id),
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
      ...(next.to === "approved"
        ? await this.moveOn(tx, row.videoId)
        : { done: false }),
    } as const;
  }

  /**
   * Starts the next step, or finds the video done. Whatever goes wrong there,
   * this result is good: only the start is undone, and the repair pass tries it
   * again, so the worker never makes the result twice. When the connection is
   * gone nothing can be kept: the caller's next write then fails, and with it
   * the whole transaction.
   */
  private async moveOn(
    tx: Tx,
    videoId: string,
  ): Promise<{ done: boolean; problem?: string }> {
    try {
      const moved = await tx.transaction(async (inner) =>
        this.approved?.(inner, videoId),
      );
      return { done: moved?.done ?? false };
    } catch (error) {
      return { done: false, problem: reasonOf(error) };
    }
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
      return this.failTake(job, job.data.takeId, failure, request.data.attempt);
    const { stepId, stepVersion } = job.data;

    if (reason === "usage_limit") {
      // Every agent is limited: pause, and come back once the limit resets (TRD §6). No retry is used up.
      const result = await this.apply(
        stepId,
        stepVersion,
        { type: "usage_limited" },
        failure,
        () => ({ type: "usage_limit", actor: "worker", data: { retryAt } }),
        this.reportOf(jobId, request.data.attempt, async (tx, paused) => {
          await this.endJob(jobId, tx, paused);
          if (paused.status === "recorded")
            await this.sendStep(
              tx,
              {
                id: stepId,
                kind: (paused as Extract<Applied, { status: "recorded" }>).kind,
                version: stepVersion,
              },
              new Date(retryAt!),
            );
        }),
      );
      if (result.status === "recorded")
        this.emit({
          type: "usage_limit",
          videoId: result.videoId,
          kind: result.kind,
          retryAt: retryAt!,
        });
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
      this.reportOf(jobId, request.data.attempt, (tx, result) =>
        this.failJob(jobId, failure, tx, result),
      ),
    );
    this.failedForGood(result, reason, cause);
    return recorded(result);
  }

  /**
   * The job is over. One that was taken back waits for its retry: it ends too,
   * or it would run beside what this report started. A report that changed
   * nothing leaves it, as what it is about may still count on that retry.
   */
  private async endJob(
    jobId: string,
    tx: Tx,
    result: { status: string },
  ): Promise<void> {
    const waiting = result.status !== "ignored";
    await this.queue.complete(jobId, { tx, waiting });
  }

  /** pg-boss re-queues with backoff while retries remain (same limit as the domain); a lasting failure ends the job. */
  private async failJob(
    jobId: string,
    failure: StepFailure,
    tx: Tx,
    result: { status: string },
  ): Promise<void> {
    if (failure.cause) await this.endJob(jobId, tx, result);
    else await this.queue.fail(jobId, failure, tx);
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
      // pg-boss ends this job itself; reported twice, the second time is ignored.
      direct,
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

  /** Records how an attempt ended, and settles its job (`report`) in the same transaction. */
  private async apply(
    stepId: string,
    stepVersion: number,
    event: StepEvent,
    failure: StepFailure,
    news: (agent: AgentId | null | undefined) => NewEvent,
    report: Report,
  ): Promise<Applied> {
    return this.db.transaction(async (tx) => {
      const row = await lockStep(tx, stepId);
      return report<Applied>(tx, async () => {
        const run = await endRun(tx, { stepId });
        if (row.version !== stepVersion || row.status !== "running")
          return { status: "ignored" };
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
        };
      });
    });
  }

  /** A trend scan's result (FR-TP-2): stored by TrendService; a scan uploads nothing. */
  private async completeScan(
    scanId: string,
    request: CompleteRequest,
    report: Report,
  ): Promise<CompleteResult> {
    if (request.assetIds.length > 0)
      throw new RejectedError("a trend scan uploads no assets");
    const result = await this.scans().complete(scanId, request.output, report);
    return result.status === "recorded"
      ? { status: "completed", scanStatus: result.scanStatus }
      : result;
  }

  /** A STYLE.md for the owner to review (FR-CH-5): stored by StyleService. */
  private async completeStyle(
    styleRunId: string,
    request: CompleteRequest,
    report: Report,
  ): Promise<CompleteResult> {
    if (request.assetIds.length > 0)
      throw new RejectedError("a style job uploads no assets");
    const { output } = request;
    const result = await this.guides().complete(styleRunId, output, report);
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
    if (request.reason === "usage_limit")
      return service.paused(
        id,
        failure,
        this.reportOf(job.id, request.attempt, async (tx, paused) => {
          await this.endJob(job.id, tx, paused);
          if (paused.status === "recorded")
            await this.queue.send(
              job.data,
              "scanId" in job.data ? "trend_scan" : "style",
              { startAfter: new Date(request.retryAt!), tx },
            );
        }),
      );
    const { retry } = retryDecision(job.retryCount + 1, !!failure.cause);
    return service.failed(
      id,
      failure,
      retry,
      this.reportOf(job.id, request.attempt, (tx, result) =>
        this.failJob(job.id, failure, tx, result),
      ),
    );
  }

  /** A test take's audio (FR-VO-7), kept by VoiceService. */
  private async completeTake(
    takeId: string,
    { output, assetIds }: CompleteRequest,
    report: Report,
  ): Promise<CompleteResult> {
    const result = await this.lab().complete(takeId, output, assetIds, report);
    return result.status === "recorded"
      ? { status: "completed", takeStatus: result.takeStatus }
      : result;
  }

  /** No agent speaks a take, so every failure uses the retries. */
  private async failTake(
    job: QueuedJob,
    takeId: string,
    failure: StepFailure,
    attempt: number | undefined,
  ): Promise<FailResult> {
    const { retry } = retryDecision(job.retryCount + 1, !!failure.cause);
    return this.lab().failed(
      takeId,
      failure,
      retry,
      this.reportOf(job.id, attempt, (tx, result) =>
        this.failJob(job.id, failure, tx, result),
      ),
    );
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
      const row = await findStep(tx, payload.stepId);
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
