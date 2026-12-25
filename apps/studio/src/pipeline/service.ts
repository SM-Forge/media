import { isDeepStrictEqual } from "node:util";
import {
  readsComments,
  agentAnswer,
  asLibraryConfig,
  hasAgent,
  libraryVoice,
  revisionComment,
  sameSpeaker,
  STEP_KINDS,
  STEP_OUTPUTS,
  voiceAgain,
  voiceIssues,
  VoiceInput,
  type EventType,
  type GateAction,
  type Language,
  type Mode,
  type StepDiff,
  type StepKind,
  type VideoVoiceChoice,
} from "@media/schema";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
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
import { versionFor } from "../voices/versions.js";
import { keepDrawings } from "./drawings.js";
import { keepSounds, samePreview } from "./sounds.js";
import {
  INPUT_BUILDERS,
  type InputBuilder,
  type InputContext,
} from "./inputs.js";
import { markDownstreamStale, type StepRow, type Tx } from "./steps.js";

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
/** What `advance` did: queued a job, or finished the video. */
type Advanced = { stepId: string } | { done: true } | undefined;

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
          if (row.kind === "preview" && !samePreview(row.output, output.data))
            throw new RejectedError(
              "an edit of a preview can only choose among its own sounds",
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
          if (hasAgent(row.kind) && !action.comment && open.length === 0)
            throw new RejectedError("a regeneration needs a comment");
          const comment = action.comment || null;
          const id = await newVersion(
            tx,
            row,
            comment,
            withComment(
              await this.freshInput(tx, row, { another: true }),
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

  /**
   * TRD §6: the owner retries a failed step; it runs again as a new version,
   * with the settings as they are now and what the owner asked for before.
   */
  async retry(stepId: string): Promise<string> {
    const after = await this.db.transaction(async (tx) => {
      const row = await this.current(tx, stepId);
      apply(row, { type: "retry" });
      const id = await this.startAgain(tx, row);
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
      const stop = await stopJob(tx, row);
      await ownerDid(tx, row, "step_cancelled");
      return { videoId: row.videoId, stop };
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
   * FR-VO-11: the video's own voice; null: the channel's. A take that exists
   * stays until the owner has it made again. One that another voice is
   * speaking now is stopped, and starts again with this one.
   */
  async setVoice(
    videoId: string,
    choice: VideoVoiceChoice | null,
  ): Promise<void> {
    const after = await this.db.transaction(async (tx): Promise<After> => {
      const known = await latestVoice(tx, videoId);
      const row = known && (await this.current(tx, known.id));
      const { v, c } = await this.open(tx, videoId);
      if (!known && (await latestVoice(tx, videoId)))
        throw new ConflictError("the voice has just started: try again");
      const chosen = choice && (await chosenVoice(tx, choice, c.language));
      const config = chosen?.config ?? null;
      const versionId = chosen?.versionId ?? null;
      const voice = config ?? c.voice;
      if (
        !isDeepStrictEqual([v.voice, v.voiceVersionId], [config, versionId])
      ) {
        await tx
          .update(video)
          .set({ voice: config, voiceVersionId: versionId })
          .where(eq(video.id, videoId));
        await recordEvent(tx, {
          type: "video_voice_changed",
          actor: "owner",
          videoId,
          data: chosen ? { name: chosen.name, version: chosen.version } : {},
        });
      }
      const spoken = VoiceInput.safeParse(row?.input).data?.voice;
      const active = row?.status === "pending" || row?.status === "running";
      if (!active || (spoken && sameSpeaker(spoken, voice, c.language)))
        return { videoId };
      // Not in the queue yet: its job reads the input when it starts.
      if (row.status === "pending") {
        await tx
          .update(step)
          .set({ input: await this.freshInput(tx, row) })
          .where(eq(step.id, row.id));
        return { videoId };
      }
      const stop = await stopJob(tx, row);
      return { videoId, stop, enqueue: await this.startAgain(tx, row) };
    });
    await this.finish(after);
  }

  /**
   * FR-PL-1: start the first step that is not approved yet, if it has not
   * started (or went stale, FR-PL-6). Once `publish_pack` is approved the video is done.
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
          if (kind === "final") {
            await keepDrawings(tx, v, approved);
            await keepSounds(tx, v, approved);
          }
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
        return { stepId: created!.id };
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

  /** A new version of a step that is not running any more, with what the owner asked for. */
  private async startAgain(tx: Tx, row: StepRow): Promise<string> {
    const input = await this.freshInput(tx, row);
    return newVersion(tx, row, row.comment, withComment(input, askedIn(row)));
  }

  /**
   * The step's input, built from the video and its channel as they are now,
   * and from the same approved steps: a newer approval would have made this
   * one stale (FR-PL-6).
   */
  private async freshInput(
    tx: Tx,
    row: StepRow,
    { another = false } = {},
  ): Promise<unknown> {
    const build = this.builders[row.kind];
    if (!build) return row.input;
    const [now] = await tx
      .select({ video, channel })
      .from(video)
      .innerJoin(channel, eq(channel.id, video.channelId))
      .where(eq(video.id, row.videoId));
    const before = STEP_KINDS.slice(0, STEP_KINDS.indexOf(row.kind));
    const approved: InputContext["approved"] = {};
    for (const { kind, version, output } of await tx
      .select()
      .from(step)
      .where(
        and(
          eq(step.videoId, row.videoId),
          eq(step.status, "approved"),
          inArray(step.kind, before),
        ),
      )
      .orderBy(asc(step.version)))
      approved[kind] = { version, output };
    try {
      const input = build({ ...now!, approved });
      return row.kind === "voice" ? respoken(row.input, input, another) : input;
    } catch (error) {
      if ((error as Error).name !== "ZodError") throw error;
      throw new RejectedError(
        `the ${row.kind} cannot be made again: an earlier step is in the format of an older Studio. Make that one again first`,
      );
    }
  }

  private async finish(after: After): Promise<string> {
    if (after.stop) await this.jobs.stop(after.stop);
    if (after.enqueue) await this.jobs.enqueueStep(after.enqueue);
    if (after.advance) await this.advance(after.videoId);
    return after.videoId;
  }

  /** Locks a video that can still change; its channel comes with it. */
  private async open(tx: Tx, videoId: string) {
    const [found] = await tx
      .select({ v: video, c: channel })
      .from(video)
      .innerJoin(channel, eq(channel.id, video.channelId))
      .where(eq(video.id, videoId))
      .for("update", { of: video });
    if (!found) throw new NotFoundError(`unknown video ${videoId}`);
    notInSample(found.c);
    if (found.v.status !== "in_progress") throw closed(found.v.status);
    return found;
  }

  /** Locks the step and its video; only the latest version of a video in progress can change. */
  private async current(tx: Tx, stepId: string): Promise<StepRow> {
    const [row] = await tx
      .select()
      .from(step)
      .where(eq(step.id, stepId))
      .for("update");
    if (!row) throw new NotFoundError(`unknown step ${stepId}`);
    await this.open(tx, row.videoId);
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

async function latestVoice(tx: Tx, videoId: string) {
  const [row] = await tx
    .select({ id: step.id })
    .from(step)
    .where(and(eq(step.videoId, videoId), eq(step.kind, "voice")))
    .orderBy(desc(step.version))
    .limit(1);
  return row;
}

/** The settings of the voice the owner picked for a video, and what it is called. */
async function chosenVoice(
  tx: Tx,
  choice: VideoVoiceChoice,
  language: Language,
) {
  if ("versionId" in choice) {
    const { versionId } = choice;
    const { v, name } = await versionFor(tx, versionId, language);
    return { config: v.config, versionId, name, version: v.version };
  }
  const config = asLibraryConfig(choice.libraryVoice);
  const issues = voiceIssues(config, language);
  if (issues.length > 0) throw new RejectedError("invalid voice", issues);
  const { name } = libraryVoice(choice.libraryVoice)!;
  return { config, versionId: null, name, version: undefined };
}

/** Ends a running step as `cancelled`; returns the job its worker must drop. */
async function stopJob(tx: Tx, row: StepRow): Promise<string | undefined> {
  const next = apply(row, { type: "cancel" });
  await tx
    .update(step)
    .set({ status: next.to, failure: CANCELLED })
    .where(eq(step.id, row.id));
  return (await endRun(tx, { stepId: row.id }))?.jobId;
}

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

/** What the owner asked the step's agent for, as `withComment` put it in its input. */
const askedIn = ({ input }: StepRow): string | null =>
  (input as { comment?: string | null } | null)?.comment ?? null;

/** The voice step's new input, in the variation that comes after the one before. */
function respoken(before: unknown, input: unknown, another: boolean): unknown {
  const [was, now] = [before, input].map((i) => VoiceInput.safeParse(i).data);
  if (!was || !now) return input;
  const { language } = now;
  return {
    ...now,
    voice: voiceAgain(was.voice, now.voice, { language, another }),
  };
}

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
