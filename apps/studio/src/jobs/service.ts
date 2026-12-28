import { isDeepStrictEqual } from "node:util";
import {
  isStepOn,
  CompleteRequest,
  DrawingOutput,
  drawnScene,
  FailRequest,
  StepJobKind,
  StoryboardDraft,
  StoryboardInput,
  undrawn,
  type AgentId,
  type ClaimedJob,
  type Drawing,
  type DrawingInput,
  type DrawingJobPayload,
  type FailCause,
  type JobPayload,
  type JobProgress,
  PreviewInput,
  type PicturesJobPayload,
  type Lane,
  type StepFailure,
  type StepJobPayload,
  type StoryboardOutput,
  type StyleRunStatus,
  type TrendScanStatus,
  type VoiceTakeStatus,
  type WorkerInfo,
} from "@media/schema";
import { eq } from "drizzle-orm";
import { judge, type Verdict } from "../autopilot/checks.js";
import { videoFailed, type PausedChannel } from "../autopilot/outcomes.js";
import { recordEvent, type NewEvent } from "../activity/events.js";
import {
  endRun,
  endRuns,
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
  stepsBefore,
  retryDecision,
  transition,
  type StepEvent,
} from "../domain/index.js";
import { currentAgents } from "../settings.js";
import { jobOutputSchema, outputAssetIds } from "../pipeline/outputs.js";
import { forWorker } from "../pipeline/drawings.js";
import { pictureInput } from "../pipeline/inputs.js";
import { inputAtStart } from "../pipeline/recent.js";
import { approvedAhead } from "../pipeline/thumbnail.js";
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
import { direct, type Ignored, type Report } from "./report.js";

export type CompleteResult =
  | { status: "completed"; pictures: true }
  | { status: "completed"; stepStatus: StepRow["status"] }
  | { status: "completed"; scanStatus: TrendScanStatus }
  | { status: "completed"; takeStatus: VoiceTakeStatus }
  | { status: "completed"; styleStatus: StyleRunStatus }
  /** The step already moved on (a duplicate complete, or a newer version): nothing changed. */
  | { status: "ignored" };

export type FailResult =
  | { status: "recorded"; pictures: true }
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
      /** Its channel's Autopilot has paused itself after this failure. */
      paused?: PausedChannel | undefined;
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
type JobStep = Pick<
  StepRow,
  "id" | "videoId" | "kind" | "version" | "status"
> & {
  /** The scenes of a saved plan that are still to be drawn (V12-62). */
  toDraw: string[] | null;
};

/** A result that was kept, and what it did to its step and its video. */
interface Saved {
  status: "completed";
  stepStatus: StepRow["status"];
  videoId: string;
  kind: StepRow["kind"];
  done: boolean;
  problem?: string;
  /** What a check decided about it (V14-7). */
  verdict?: Verdict | null;
}
/** Whether a gate that opens is for the owner now: not while a repair is due, nor for a video left out. */
const asks = (verdict: Verdict | null | undefined) =>
  !verdict || verdict.state === "asked";
const IGNORED = { status: "ignored" } as const;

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
  private repairDue: ((videoId: string) => void) | undefined;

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

  /** A check found a fault that is to be repaired; it is in the database already. */
  onRepairDue(listener: (videoId: string) => void): void {
    this.repairDue = listener;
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
    if (row.kind === "final") await this.stopPictures(tx, row.videoId, true);
    if (row.version > 1 && stepsBefore("preview").includes(row.kind))
      await this.stopPictures(tx, row.videoId);
    await this.sendStep(tx, row);
  }

  /**
   * Sends the job of a step that should have one and has none; false when it
   * has. The caller has locked the video, so nothing else sends it meanwhile.
   */
  async restoreJob(tx: Tx, row: JobStep): Promise<boolean> {
    const payload = { stepId: row.id, stepVersion: row.version };
    const retryAt =
      row.status === "paused_usage_limit"
        ? await resumesAt(tx, row.videoId, row)
        : null;
    const startAfter = retryAt ? new Date(retryAt) : undefined;
    if (row.toDraw) {
      let sent = false;
      for (const sceneId of row.toDraw) {
        if (await this.queue.holds({ ...payload, sceneId }, tx)) continue;
        await this.queue.send({ ...payload, sceneId }, "drawing", {
          startAfter,
          tx,
        });
        sent = true;
      }
      return sent;
    }
    if (await this.queue.holds(payload, tx)) return false;
    if (row.status === "pending") {
      await this.startStep(tx, row.id);
      return true;
    }
    await endRun(tx, { stepId: row.id });
    await this.sendStep(tx, row, startAfter);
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

  /** Sent only with the new preview. The approved voice identifies the video
   * for activity, but no step waits for this job or repairs it. */
  async pictures(tx: Tx, voice: StepRow, previewId: string) {
    await this.queue.send(
      { voiceId: voice.id, previewId, picturesFor: voice.videoId },
      "pictures",
      { tx },
    );
  }

  /** The cascade removes the runs after the jobs have stopped. */
  stopVideos(tx: Tx, ids: string[]) {
    return this.queue.stopVideos(tx, ids);
  }

  /** The same for trend scans and STYLE.md runs, which the caller has locked. */
  stopRuns(tx: Tx, ids: string[]) {
    return this.queue.stopRuns(tx, ids);
  }

  async stopPictures(tx: Tx, videoId: string, waitingOnly = false) {
    for (const { id } of await this.queue.pictures(tx, videoId, waitingOnly)) {
      await endRun(tx, { jobId: id });
      await this.stop(tx, id);
    }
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
      const job = await nextJob(
        this.db,
        this.queue,
        lane,
        worker?.drawsApart === true,
        signal,
        worker?.drawsAhead === true,
        isStepOn("thumbnail") && worker?.makesThumbnails === true,
        worker?.takesCover === true,
        worker?.measures === true,
      );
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
    if ("picturesFor" in data)
      return this.preparePictures(id, data, attempt, by);
    if ("sceneId" in data) return this.prepareDrawing(id, data, attempt, by);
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
    if ("picturesFor" in payload) {
      if (request.data.assetIds.length)
        throw new RejectedError("pictures upload no assets");
      return (await this.finishPictures(jobId, request.data.attempt))
        ? { status: "completed", pictures: true }
        : IGNORED;
    }
    if ("scanId" in payload)
      return this.completeScan(payload.scanId, request.data, report);
    if ("styleRunId" in payload)
      return this.completeStyle(payload.styleRunId, request.data, report);
    if (!this.assets && request.data.assetIds.length > 0)
      throw new RejectedError("object storage is not configured");
    try {
      await this.assets?.verify(request.data.assetIds);
    } catch (error) {
      // Deletion can win while HEAD is in flight. A rejected completion
      // would make the worker report a failure for the same vanished step.
      if (
        "stepId" in payload &&
        !(
          await this.db
            .select({ id: step.id })
            .from(step)
            .where(eq(step.id, payload.stepId))
        ).length
      )
        return IGNORED;
      throw error;
    }
    if ("takeId" in payload)
      return this.completeTake(payload.takeId, request.data, report);
    const result = await this.db.transaction(async (tx) => {
      const row = await findStep(tx, payload.stepId);
      if (!row) return IGNORED;
      return report(tx, () =>
        "sceneId" in payload
          ? this.saveDrawing(tx, row, payload, answered(request.data), jobId)
          : this.save(tx, row, payload.stepVersion, request.data),
      );
    });
    this.tell(result);
    return result.status === "completed"
      ? { status: "completed", stepStatus: result.stepStatus }
      : result;
  }

  /** After the commit: what a kept result means for the owner, and for the log. */
  private tell(result: Saved | Ignored): void {
    if (result.status === "ignored") return;
    const { stepStatus, videoId, kind, done, problem, verdict } = result;
    if (stepStatus === "waiting_owner" && asks(verdict))
      this.emit({
        type: "gate",
        videoId,
        kind,
        ...(verdict && { why: verdict.why }),
      });
    if (verdict?.paused)
      this.emit({ type: "autopilot_paused", ...verdict.paused });
    if (verdict?.state === "repair") this.repairDue?.(videoId);
    if (done) this.emit({ type: "done", videoId });
    if (problem) this.stoodStill?.({ videoId, problem });
  }

  /** Saves the result of a step's job: the step's output, or a plan whose drawings are made next. */
  private async save(
    tx: Tx,
    row: StepRow,
    stepVersion: number,
    request: CompleteRequest,
  ): Promise<Saved | Ignored> {
    // Its plan is saved already: the runs of the step are those of its drawings.
    if (row.draft) return IGNORED;
    const run = await endRun(tx, { stepId: row.id });
    if (!isCurrent(row, stepVersion)) return IGNORED;
    const agent = run?.agent ?? null;
    if (row.kind === "storyboard") {
      const draft = StoryboardDraft.safeParse(request.output).data;
      if (draft) return this.saveDraft(tx, row, draft, agent);
    }
    const output = checked(row, request.output);
    const foreign = outputAssetIds(output).filter(
      (id) => !request.assetIds.includes(id),
    );
    if (foreign.length > 0)
      throw new RejectedError(
        `the output names assets the job did not upload: ${foreign.join(", ")}`,
      );
    return this.finish(tx, row, output, agent);
  }

  /** V12-62: the plan is saved, and each drawing it asks for is a job. The step still runs. */
  private async saveDraft(
    tx: Tx,
    row: StepRow,
    { toDraw, ...answer }: StoryboardDraft,
    agent: AgentId | null,
  ): Promise<Saved> {
    const output = checked(row, answer) as StoryboardOutput;
    if (!isDeepStrictEqual(toDraw, undrawn(output.plan)))
      throw new RejectedError("toDraw does not name the scenes to draw");
    // Whatever becomes of the drawings, the step can end.
    checked(
      row,
      toDraw.reduce((o, sceneId) => drawnIn(o, sceneId, undefined), output),
    );
    await tx
      .update(step)
      .set({ draft: { output, toDraw, agent }, failure: null })
      .where(eq(step.id, row.id));
    for (const sceneId of toDraw)
      await this.queue.send(
        { stepId: row.id, stepVersion: row.version, sceneId },
        "drawing",
        { tx },
      );
    return stillRuns(row);
  }

  /**
   * Puts a drawing in its saved plan; without one, the scene planned instead
   * (FR-SB-6). The last one finishes the step. The caller has locked the step, so
   * two that end at one moment come one after the other, and the second sees
   * what the first left.
   */
  private async saveDrawing(
    tx: Tx,
    row: StepRow,
    { stepVersion, sceneId }: DrawingJobPayload,
    drawing: Drawing | undefined,
    /** Not known of a job that expired: its run ends with the step. */
    jobId?: string,
  ): Promise<Saved | Ignored> {
    if (jobId) await endRuns(tx, { jobId });
    const { draft } = row;
    if (!isDrawn(row, stepVersion) || !draft?.toDraw.includes(sceneId))
      return IGNORED;
    const output = drawnIn(draft.output, sceneId, drawing);
    const valid = checked(row, output);
    const toDraw = draft.toDraw.filter((id) => id !== sceneId);
    if (toDraw.length === 0) {
      await endRuns(tx, { stepId: row.id });
      return this.finish(tx, row, valid, draft.agent);
    }
    await tx
      .update(step)
      .set({ draft: { ...draft, output, toDraw } })
      .where(eq(step.id, row.id));
    return stillRuns(row);
  }

  /** The step has its output: it goes to its gate or, when none holds it, moves its video on. */
  private async finish(
    tx: Tx,
    row: StepRow,
    output: unknown,
    agent: AgentId | null,
  ): Promise<Saved> {
    // What the owner approved before it was made.
    const ahead = approvedAhead(row);
    // A check can stop it at its gate, in every mode (FR-AP-3).
    const verdict = ahead ? null : await judge(tx, row, output);
    const mode = ahead ? "auto" : verdict ? "manual" : await modeFor(tx, row);
    const next = transition(row.status, { type: "completed", mode });
    await tx
      .update(step)
      .set({ status: next.to, output, draft: null, failure: null })
      .where(eq(step.id, row.id));
    if (next.staleDownstream) await markDownstreamStale(tx, row);
    if (asks(verdict))
      await recordEvent(tx, {
        ...of(row),
        agent,
        ...(ahead && row.kind === "thumbnail"
          ? { type: "step_approved", actor: "owner" }
          : next.to === "approved"
            ? { type: "step_auto_approved", actor: "system" }
            : { type: "gate_opened", actor: agent ? "agent" : "worker" }),
      });
    return {
      status: "completed",
      stepStatus: next.to,
      videoId: row.videoId,
      kind: row.kind,
      verdict,
      ...(next.to === "approved"
        ? await this.moveOn(tx, row.videoId)
        : { done: false }),
    };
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
    if ("picturesFor" in job.data)
      return (await this.finishPictures(jobId, request.data.attempt, failure))
        ? { status: "recorded", pictures: true }
        : IGNORED;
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
    if ("sceneId" in job.data)
      return this.failDrawing(job, job.data, failure, request.data);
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
   * A drawing that did not end well, as when its worker stopped, is tried again.
   * When that is over, it gives its place to the scene planned instead
   * (FR-SB-6). When every agent is limited, it waits for the reset (V12-80).
   */
  private async failDrawing(
    job: QueuedJob,
    payload: DrawingJobPayload,
    failure: StepFailure,
    { attempt, reason, retryAt }: FailRequest,
  ): Promise<FailResult> {
    if (reason === "usage_limit")
      return this.pauseDrawing(job, payload, failure, attempt, retryAt!);
    const { retry } = retryDecision(job.retryCount + 1, !!failure.cause);
    const report = this.reportOf(job.id, attempt, (tx, result) =>
      retry
        ? this.queue.fail(job.id, failure, tx)
        : this.endJob(job.id, tx, result),
    );
    const result = await this.db.transaction(async (tx) => {
      const row = await findStep(tx, payload.stepId);
      if (!row) return IGNORED;
      return report<Saved | Ignored>(tx, async () => {
        if (!retry)
          return this.saveDrawing(tx, row, payload, undefined, job.id);
        await endRuns(tx, { jobId: job.id });
        return isDrawn(row, payload.stepVersion) ? stillRuns(row) : IGNORED;
      });
    });
    this.tell(result);
    return result.status === "completed"
      ? { status: "recorded", stepStatus: result.stepStatus }
      : result;
  }

  /**
   * V12-80: every agent is at its limit. The drawing comes back once it resets,
   * and its step is paused until then, so that the owner sees why nothing moves.
   * Another drawing of the plan may still be at work: its result counts, and
   * the step stays paused as long as one waits. No retry is used up.
   */
  private async pauseDrawing(
    job: QueuedJob,
    payload: DrawingJobPayload,
    failure: StepFailure,
    attempt: number | undefined,
    retryAt: string,
  ): Promise<FailResult> {
    let told: { videoId: string; kind: StepRow["kind"] } | undefined;
    const report = this.reportOf(job.id, attempt, (tx, result) =>
      this.endJob(job.id, tx, result),
    );
    const result = await this.db.transaction(async (tx) => {
      const row = await findStep(tx, payload.stepId);
      if (!row) return IGNORED;
      const paused = await report<Saved | Ignored>(tx, async () => {
        // Said twice, the second time would send the drawing once more.
        if (!(await this.queue.touch(job.id, tx))) return IGNORED;
        await endRuns(tx, { jobId: job.id });
        if (
          !isDrawn(row, payload.stepVersion) ||
          !row.draft?.toDraw.includes(payload.sceneId)
        )
          return IGNORED;
        // The second drawing meets the same limit: it is said once.
        if (row.status === "paused_usage_limit") return stillRuns(row);
        const next = transition(row.status, { type: "usage_limited" });
        await tx
          .update(step)
          .set({ status: next.to, failure })
          .where(eq(step.id, row.id));
        await recordEvent(tx, {
          ...of(row),
          type: "usage_limit",
          actor: "worker",
          data: { retryAt },
        });
        told = { videoId: row.videoId, kind: row.kind };
        return stillRuns({ ...row, status: next.to });
      });
      if (paused.status === "completed")
        await this.queue.send(payload, "drawing", {
          startAfter: new Date(retryAt),
          tx,
        });
      return paused;
    });
    if (told) this.emit({ type: "usage_limit", ...told, retryAt });
    return result.status === "completed"
      ? { status: "recorded", stepStatus: result.stepStatus }
      : result;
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
    if ("picturesFor" in payload) return;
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
    if ("sceneId" in payload) {
      this.tell(
        await this.db.transaction(async (tx) => {
          const row = await findStep(tx, payload.stepId);
          return row ? this.saveDrawing(tx, row, payload, undefined) : IGNORED;
        }),
      );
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
      false,
    );
    this.failedForGood(result, "timeout");
  }

  /** FR-NT-1: a step that failed with no retry left. */
  private failedForGood(
    result: Applied,
    reason: string,
    cause?: FailCause,
  ): void {
    if (result.status !== "recorded" || result.stepStatus !== "failed") return;
    this.emit({
      type: "failed",
      videoId: result.videoId,
      kind: result.kind,
      reason,
      ...(cause && { cause }),
    });
    if (result.paused)
      this.emit({ type: "autopilot_paused", ...result.paused });
  }

  /** Records how an attempt ended, and settles its job (`report`) in the same transaction. */
  private async apply(
    stepId: string,
    stepVersion: number,
    event: StepEvent,
    failure: StepFailure,
    news: (agent: AgentId | null | undefined) => NewEvent,
    report: Report,
    /** False: no worker said it; the job expired. */
    reported = true,
  ): Promise<Applied> {
    return this.db.transaction(async (tx) => {
      const row = await findStep(tx, stepId);
      if (!row) return IGNORED;
      return report<Applied>(tx, async () => {
        // The plan is saved: what runs now are its drawings.
        if (row.draft) return IGNORED;
        const run = await endRun(tx, { stepId });
        if (!isCurrent(row, stepVersion)) return IGNORED;
        const next = transition(row.status, event);
        await tx
          .update(step)
          .set({ status: next.to, failure })
          .where(eq(step.id, row.id));
        await recordEvent(tx, { ...of(row), ...news(run?.agent) });
        const paused =
          next.to === "failed"
            ? await videoFailed(tx, row, failure, reported)
            : undefined;
        return {
          status: "recorded",
          stepStatus: next.to,
          videoId: row.videoId,
          kind: row.kind,
          paused,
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
    if ("picturesFor" in payload)
      throw new RejectedError("pictures upload no assets");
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
      if (!row || row.version !== payload.stepVersion || row.draft)
        return undefined;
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

  private preparePictures(
    jobId: string,
    { voiceId, previewId }: PicturesJobPayload,
    attempt: number,
    by: string,
  ): Promise<ClaimedJob | undefined> {
    return this.db.transaction(async (tx) => {
      const preview = await findStep(tx, previewId);
      if (
        !preview ||
        preview.status === "stale" ||
        !(await this.queue.touch(jobId, tx))
      )
        return undefined;
      const source = PreviewInput.safeParse(preview.input).data;
      const [c] = await tx
        .select({ channel })
        .from(video)
        .innerJoin(channel, eq(video.channelId, channel.id))
        .where(eq(video.id, preview.videoId));
      if (!source || !c || c.channel.avatar?.presence === "always")
        return undefined;
      await startRun(tx, {
        jobId,
        kind: "pictures",
        stepId: voiceId,
        workerId: by,
        attempt,
      });
      return {
        id: jobId,
        kind: "pictures" as const,
        input: { ...pictureInput(c.channel, source), redraw: false },
        attempt,
      };
    });
  }

  /** Only the queue and activity change. The worker logs the failure. */
  private finishPictures(
    jobId: string,
    attempt: number | undefined,
    failure?: StepFailure,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      if (
        attempt !== undefined &&
        !(await this.queue.isAttempt(jobId, attempt, tx))
      )
        return false;
      if (!(await this.queue.touch(jobId, tx))) return false;
      await endRun(tx, { jobId });
      if (failure) await this.queue.fail(jobId, failure, tx);
      else await this.queue.complete(jobId, { tx });
      return true;
    });
  }

  /** Hands out one drawing of a saved plan, resuming a usage-limit pause; undefined means drop the job. */
  private async prepareDrawing(
    jobId: string,
    { stepId, stepVersion, sceneId }: DrawingJobPayload,
    attempt: number,
    by: string,
  ): Promise<ClaimedJob | undefined> {
    return this.db.transaction(async (tx) => {
      const row = await findStep(tx, stepId);
      if (!row || !isDrawn(row, stepVersion)) return undefined;
      if (!row.draft?.toDraw.includes(sceneId)) return undefined;
      if (row.status === "paused_usage_limit") {
        const next = transition(row.status, { type: "usage_reset" });
        await tx
          .update(step)
          .set({ status: next.to, failure: null })
          .where(eq(step.id, row.id));
      }
      const { script, facts, brandKit, agentOrder } = StoryboardInput.parse(
        row.input,
      );
      await startRun(tx, {
        jobId,
        kind: "drawing",
        stepId,
        workerId: by,
        attempt,
      });
      const input: DrawingInput = {
        script,
        facts,
        brandKit,
        agentOrder,
        plan: row.draft.output.plan,
        sceneId,
      };
      return {
        id: jobId,
        kind: "drawing",
        stepId,
        stepVersion,
        attempt,
        input,
      };
    });
  }
}

/** Whether a report about this version still counts. */
const isCurrent = (row: StepRow, version: number): boolean =>
  row.version === version && row.status === "running";

/** The same for its drawings, which count while the step waits for a limit too (V12-80). */
const isDrawn = (row: StepRow, version: number): boolean =>
  row.version === version &&
  (row.status === "running" || row.status === "paused_usage_limit");

const stillRuns = ({ status, videoId, kind }: StepRow): Saved => ({
  status: "completed",
  stepStatus: status,
  videoId,
  kind,
  done: false,
});

/** The output of a step's job, held to the step's rules. */
function checked(row: StepRow, output: unknown): unknown {
  const parsed = jobOutputSchema(row.kind, row.input).safeParse(output);
  if (!parsed.success)
    throw new RejectedError(
      `output does not match the ${row.kind} schema`,
      parsed.error.issues,
    );
  return parsed.data;
}

/** What a drawing job made; undefined when it says why there is nothing. */
function answered({ output, assetIds }: CompleteRequest): Drawing | undefined {
  if (assetIds.length > 0)
    throw new RejectedError("a drawing uploads no assets");
  const parsed = DrawingOutput.safeParse(output);
  if (!parsed.success)
    throw new RejectedError(
      "output does not match the drawing schema",
      parsed.error.issues,
    );
  return "drawing" in parsed.data ? parsed.data.drawing : undefined;
}

/** The storyboard with this scene settled. */
const drawnIn = (
  output: StoryboardOutput,
  sceneId: string,
  drawing: Drawing | undefined,
): StoryboardOutput => ({
  ...output,
  plan: {
    ...output.plan,
    scenes: output.plan.scenes.map((s) =>
      s.id === sceneId ? drawnScene(s, drawing) : s,
    ),
  },
});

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
