import {
  readsComments,
  agentAnswer,
  revisionComment,
  STEP_KINDS,
  STEP_OUTPUTS,
  type EventType,
  type GateAction,
  type Mode,
  type StepDiff,
  type StepKind,
} from "@media/schema";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { recordEvent, settleNotifications } from "../activity/events.js";
import { endRun } from "../activity/runs.js";
import type { Db } from "../db/client.js";
import { channel, step, video, videoComment } from "../db/schema.js";
import {
  hasJob,
  isEditable,
  InvalidTransitionError,
  lineDiff,
  outputText,
  transition,
  type StepEvent,
  type Transition,
} from "../domain/index.js";
import {
  CANCELLED,
  ConflictError,
  NotFoundError,
  RejectedError,
} from "../errors.js";
import type { JobService } from "../jobs/service.js";
import { notInSample } from "../samples/guard.js";
import { keepDrawings } from "./drawings.js";
import {
  INPUT_BUILDERS,
  type InputBuilder,
  type InputContext,
} from "./inputs.js";
import {
  markDownstreamStale,
  modeFor,
  type StepRow,
  type Tx,
} from "./steps.js";

/** What to do once the transaction has committed. */
interface After {
  videoId: string;
  enqueue?: string;
  advance?: true;
  /** The job a worker runs for a cancelled step. */
  stop?: string | undefined;
}

/**
 * The owner's side of the pipeline: gate actions (PRD FR-PL-3), retries of
 * failed steps (TRD §6), and moving a video on to its next step once a step
 * is approved (FR-PL-1, FR-PL-6). Every change goes through the domain state
 * machine inside one transaction that locks the step and its video.
 */
/** What `advance` did: queued a job, opened a gate with no job, or finished the video. */
type Advanced =
  { stepId: string } | { gate: StepKind } | { done: true } | undefined;

export class PipelineService {
  constructor(
    private readonly db: Db,
    private readonly jobs: JobService,
    private readonly builders: Partial<
      Record<StepKind, InputBuilder>
    > = INPUT_BUILDERS,
  ) {
    jobs.onApproved((videoId) => this.advance(videoId));
  }

  /** Applies a gate action to the latest version of a step; returns its video's id. */
  async gate(stepId: string, action: GateAction): Promise<string> {
    const after = await this.db.transaction(async (tx) => {
      const row = await this.current(tx, stepId);
      const next = apply(row, { type: action.action });
      const done: After = { videoId: row.videoId };
      const record = (type: EventType, version = row.version) =>
        ownerDid(tx, { ...row, version }, type);
      switch (action.action) {
        case "approve":
          await tx
            .update(step)
            .set({ status: next.to })
            .where(eq(step.id, row.id));
          await markDownstreamStale(tx, row);
          await record("step_approved");
          return { ...done, advance: true } as const;
        case "edit": {
          // FR-PL-3: the edit is saved as a new, approved version.
          if (!isEditable(row.kind))
            throw new RejectedError(
              `the ${row.kind} output describes files the job built; regenerate it instead`,
            );
          const output = STEP_OUTPUTS[row.kind].safeParse(action.output);
          if (!output.success)
            throw new RejectedError(
              `the edit does not match the ${row.kind} schema`,
              output.error.issues,
            );
          const [edited] = await tx
            .insert(step)
            .values({
              videoId: row.videoId,
              kind: row.kind,
              version: row.version + 1,
              status: next.to,
              input: row.input,
              output: output.data,
            })
            .returning();
          await markDownstreamStale(tx, edited!);
          await record("step_edited", edited!.version);
          return { ...done, advance: true } as const;
        }
        case "regenerate": {
          if (!hasJob(row.kind))
            throw new RejectedError(
              `the ${row.kind} step has no job to run again`,
            );
          const open = await openComments(tx, row);
          if (!action.comment && open.length === 0)
            throw new RejectedError("a regeneration needs a comment");
          const comment = action.comment || null;
          const id = await newVersion(
            tx,
            row,
            comment,
            withComment(
              row.input,
              revisionComment({
                comment,
                open,
                previous: agentAnswer(row.kind, row.output),
              }),
            ),
          );
          await record("step_regenerated", row.version + 1);
          return { ...done, enqueue: id };
        }
        case "reject":
          await tx
            .update(video)
            .set({ status: "rejected" })
            .where(eq(video.id, row.videoId));
          await tx
            .update(step)
            .set({ comment: action.reason })
            .where(eq(step.id, row.id));
          await record("video_rejected");
          return done;
      }
    });
    return this.finish(after);
  }

  /** TRD §6: the owner retries a failed step; it runs again as a new version. */
  async retry(stepId: string): Promise<string> {
    const after = await this.db.transaction(async (tx) => {
      const row = await this.current(tx, stepId);
      apply(row, { type: "retry" });
      // The same input: it still holds what the owner asked for.
      const id = await newVersion(tx, row, row.comment, row.input);
      await ownerDid(tx, { ...row, version: row.version + 1 }, "step_retried");
      return { videoId: row.videoId, enqueue: id };
    });
    return this.finish(after);
  }

  /**
   * FR-PL-10: stops a step's job, whether a worker has it, it waits for one,
   * or it is paused. The step is failed as `cancelled`: `retry` starts it
   * again. A result that still comes back is ignored.
   */
  async cancel(stepId: string): Promise<string> {
    const after = await this.db.transaction(async (tx) => {
      const row = await this.current(tx, stepId);
      const next = apply(row, { type: "cancel" });
      await tx
        .update(step)
        .set({ status: next.to, failure: CANCELLED })
        .where(eq(step.id, row.id));
      const run = await endRun(tx, { stepId: row.id });
      await ownerDid(tx, row, "step_cancelled");
      return { videoId: row.videoId, stop: run?.jobId };
    });
    return this.finish(after);
  }

  /**
   * FR-PL-4: the video's own mode for a step (null: the channel default),
   * even before the step starts. It applies when the step's job ends; it
   * does not pass a gate that is already open.
   */
  async setMode(
    videoId: string,
    kind: StepKind,
    mode: Mode | null,
  ): Promise<void> {
    if (kind === "topic")
      throw new RejectedError("the topic has no gate, so it has no mode");
    await this.db.transaction(async (tx) => {
      const [v] = await tx
        .select({ status: video.status, modes: video.modes })
        .from(video)
        .where(eq(video.id, videoId))
        .for("update");
      if (!v) throw new NotFoundError(`unknown video ${videoId}`);
      if (v.status !== "in_progress") throw closed(v.status);
      if (mode === (v.modes[kind] ?? null)) return;
      const modes = { ...v.modes };
      if (mode) modes[kind] = mode;
      else delete modes[kind];
      await tx.update(video).set({ modes }).where(eq(video.id, videoId));
      await recordEvent(tx, {
        type: "step_mode_changed",
        actor: "owner",
        videoId,
        step: { kind },
        data: { mode },
      });
    });
  }

  /**
   * FR-PL-1: start the first step that is not approved yet, if it has not
   * started (or went stale, FR-PL-6). A step with no job (`preview`) goes
   * straight to its gate. Once `publish_pack` is approved the video is done.
   */
  async advance(videoId: string): Promise<void> {
    const enqueue = await this.db.transaction(async (tx): Promise<Advanced> => {
      const [v] = await tx
        .select()
        .from(video)
        .where(eq(video.id, videoId))
        .for("update");
      if (!v || v.status !== "in_progress") return undefined;
      const latest = new Map<StepKind, StepRow>();
      for (const row of await tx
        .select()
        .from(step)
        .where(eq(step.videoId, videoId))
        .orderBy(desc(step.version)))
        if (!latest.has(row.kind)) latest.set(row.kind, row);
      const approved: InputContext["approved"] = {};
      for (const kind of STEP_KINDS) {
        const row = latest.get(kind);
        if (row?.status === "approved") {
          approved[kind] = { version: row.version, output: row.output };
          if (kind === "final") await keepDrawings(tx, v, approved);
          continue;
        }
        // Running, waiting for the owner, failed or paused: nothing to start.
        if (row && row.status !== "stale") return undefined;
        const build = this.builders[kind];
        if (!build) return undefined;
        const [c] = await tx
          .select()
          .from(channel)
          .where(eq(channel.id, v.channelId));
        let input = build({ video: v, channel: c!, approved });
        if (row) {
          transition(row.status, { type: "rerun" });
          // FR-PL-9: an earlier step was revised, this one follows. Its last
          // answer fitted the old input, so the agent does not get it.
          const open = await openComments(tx, row);
          if (open.length > 0)
            input = withComment(
              input,
              revisionComment({ comment: null, open }),
            );
        }
        const [created] = await tx
          .insert(step)
          .values({
            videoId,
            kind,
            version: row ? row.version + 1 : 1,
            input,
          })
          .returning();
        if (hasJob(kind)) return { stepId: created!.id };
        // A gate with no job: its output is its input (TRD §6, `preview`).
        const next = transition("pending", {
          type: "prepared",
          mode: await modeFor(tx, created!),
        });
        await tx
          .update(step)
          .set({ status: next.to, output: input })
          .where(eq(step.id, created!.id));
        await recordEvent(tx, {
          type: next.to === "approved" ? "step_auto_approved" : "gate_opened",
          actor: "system",
          videoId,
          step: { kind, version: created!.version },
        });
        if (next.to !== "approved") return { gate: kind };
        approved[kind] = { version: created!.version, output: input };
      }
      await tx
        .update(video)
        .set({ status: "done" })
        .where(eq(video.id, videoId));
      await recordEvent(tx, { type: "video_done", actor: "system", videoId });
      return { done: true };
    });
    if (enqueue && "stepId" in enqueue)
      await this.jobs.enqueueStep(enqueue.stepId);
    else if (enqueue && "gate" in enqueue)
      this.jobs.emit({ type: "gate", videoId, kind: enqueue.gate });
    else if (enqueue) this.jobs.emit({ type: "done", videoId });
  }

  /** FR-PL-7: a version's output against the previous version's. */
  async diff(stepId: string): Promise<StepDiff> {
    const [row] = await this.db.select().from(step).where(eq(step.id, stepId));
    if (!row) throw new NotFoundError(`unknown step ${stepId}`);
    const [previous] = await this.db
      .select({ version: step.version, output: step.output })
      .from(step)
      .where(
        and(
          eq(step.videoId, row.videoId),
          eq(step.kind, row.kind),
          eq(step.version, row.version - 1),
        ),
      );
    return {
      previousVersion: previous?.version ?? null,
      lines: previous
        ? lineDiff(outputText(previous.output), outputText(row.output))
        : [],
    };
  }

  private async finish(after: After): Promise<string> {
    if (after.stop) await this.jobs.stop(after.stop);
    if (after.enqueue) await this.jobs.enqueueStep(after.enqueue);
    if (after.advance) await this.advance(after.videoId);
    return after.videoId;
  }

  /** Locks the step and its video; only the latest version of a video in progress can change. */
  private async current(tx: Tx, stepId: string): Promise<StepRow> {
    const [row] = await tx
      .select()
      .from(step)
      .where(eq(step.id, stepId))
      .for("update");
    if (!row) throw new NotFoundError(`unknown step ${stepId}`);
    const [v] = await tx
      .select({ status: video.status, sample: channel.sample })
      .from(video)
      .innerJoin(channel, eq(channel.id, video.channelId))
      .where(eq(video.id, row.videoId))
      .for("update", { of: video });
    notInSample(v!);
    if (v!.status !== "in_progress") throw closed(v!.status);
    const [newest] = await tx
      .select({ version: step.version })
      .from(step)
      .where(and(eq(step.videoId, row.videoId), eq(step.kind, row.kind)))
      .orderBy(desc(step.version))
      .limit(1);
    if (newest!.version !== row.version)
      throw new ConflictError(
        `version ${row.version} of the ${row.kind} step is not the latest (${newest!.version})`,
      );
    return row;
  }
}

const closed = (status: string) => new ConflictError(`the video is ${status}`);

/** Records what the owner did with a step, and marks its notifications read. */
async function ownerDid(
  tx: Tx,
  row: Pick<StepRow, "videoId" | "kind" | "version">,
  type: EventType,
): Promise<void> {
  await settleNotifications(tx, row.videoId, row.kind);
  await recordEvent(tx, {
    type,
    actor: "owner",
    videoId: row.videoId,
    step: { kind: row.kind, version: row.version },
  });
}

/** The state machine's answer, or a 409 naming the step's state. */
function apply(row: StepRow, event: StepEvent): Transition {
  try {
    return transition(row.status, event);
  } catch (error) {
    if (error instanceof InvalidTransitionError)
      throw new ConflictError(
        `the ${row.kind} step is ${row.status.replace("_", " ")}: "${event.type}" does not apply`,
      );
    throw error;
  }
}

/** FR-PL-9: the comments the step's agent reads: every one still open. */
async function openComments(
  tx: Tx,
  { videoId, kind }: Pick<StepRow, "videoId" | "kind">,
) {
  if (!readsComments(kind)) return [];
  return tx
    .select({
      atMs: videoComment.atMs,
      text: videoComment.text,
      context: videoComment.context,
    })
    .from(videoComment)
    .where(
      and(eq(videoComment.videoId, videoId), isNull(videoComment.resolvedAt)),
    )
    .orderBy(asc(videoComment.atMs));
}

/** The input with what the owner asks for, if its agent reads that (FR-PL-3). */
const withComment = (input: unknown, comment: string | null): unknown =>
  input && typeof input === "object" && "comment" in input
    ? { ...input, comment }
    : input;

/** A new pending version; `comment` is the owner's own words, for the page. */
async function newVersion(
  tx: Tx,
  row: StepRow,
  comment: string | null,
  input: unknown,
): Promise<string> {
  const [created] = await tx
    .insert(step)
    .values({
      videoId: row.videoId,
      kind: row.kind,
      version: row.version + 1,
      input,
      comment,
    })
    .returning({ id: step.id });
  return created!.id;
}
