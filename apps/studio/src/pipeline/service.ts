import { isDeepStrictEqual } from "node:util";
import {
  readsComments,
  commentContext,
  composeStoryboard,
  FinalInput,
  FilmRedo,
  filmFaults,
  type CheckedFilm,
  agentAnswer,
  commentLine,
  asLibraryConfig,
  hasAgent,
  isStepOn,
  libraryVoice,
  PLATFORM_LABELS,
  PublishPackInput,
  PublishPackOutput,
  revisionComment,
  sameSpeaker,
  savedPosts,
  STEP_LABELS,
  STEP_OUTPUTS,
  ThumbnailInput,
  ThumbnailOutput,
  agentIdeas,
  type ThumbnailAction,
  voiceAgain,
  voiceIssues,
  VoiceInput,
  waitsForItsHour,
  type EventType,
  type GateAction,
  type Language,
  type Mode,
  type PackTextsAction,
  type Posts,
  type StepDiff,
  type StepKind,
  type VideoVoiceChoice,
} from "@media/schema";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import { recordEvent, settleNotifications } from "../activity/events.js";
import { endRuns } from "../activity/runs.js";
import type { Db } from "../db/client.js";
import {
  account,
  asset,
  channel,
  event,
  post,
  step,
  video,
  videoComment,
} from "../db/schema.js";
import {
  canMove,
  hasJob,
  isEditable,
  InvalidTransitionError,
  latestSteps,
  lineDiff,
  needsJob,
  outputText,
  stepsBefore,
  stepsOf,
  thumbnailFits,
  transition,
  usesTheSame,
  type StepEvent,
  type Transition,
} from "../domain/index.js";
import {
  CANCELLED,
  ConflictError,
  NotFoundError,
  reasonOf,
  RejectedError,
} from "../errors.js";
import {
  atGate,
  brokenBecause,
  checksOf,
  clearCheck,
} from "../autopilot/checks.js";
import { planByItself } from "../autopilot/one-yes.js";
import { videoFinished } from "../autopilot/outcomes.js";
import { byHand } from "../autopilot/stop.js";
import type { Repaired } from "../autopilot/repairs.js";
import type { MayStart } from "../autopilot/start.js";
import { planFinished } from "../posting/planning.js";
import type { Advanced, JobService, Standstill } from "../jobs/service.js";
import { notInSample } from "../samples/guard.js";
import { versionFor } from "../voices/versions.js";
import { keepDrawings } from "./drawings.js";
import { outputAssetIds } from "./outputs.js";
import { keepSounds, samePreview } from "./sounds.js";
import {
  INPUT_BUILDERS,
  OldFormatError,
  type InputBuilder,
  type InputContext,
} from "./inputs.js";
import {
  findStep,
  lockStep,
  markDownstreamStale,
  type StepRow,
  type Tx,
  KEPT_FILES_LAST_MS,
} from "./steps.js";
import {
  chosenBy,
  imagesThere,
  notPosted,
  optionsOf,
  redrawn,
  sameTask,
  sameTexts,
} from "./thumbnail.js";

/** The video a change was about, to tell the owner once it has committed. */
type After = { videoId: string } & Partial<Advanced>;

/** What the repair pass did for a video, or why it could not. */
export type Repair = ({ videoId: string } & Advanced) | Standstill;

/**
 * Who has something made. Only the owner's own request takes a video out of a
 * Stop from before (`byHand`, ADR-M25), in the transaction that starts it;
 * whatever the Studio repairs by itself leaves it held. A yes is no start.
 */
export type By = "owner" | "studio";

export const NOTHING: Advanced = { started: [], done: false };

/**
 * The owner's side of the pipeline: gate actions (PRD FR-PL-3), retries of
 * failed steps (TRD §6), and moving a video on to its next step once a step
 * is approved (FR-PL-1, FR-PL-6). Every change goes through the domain state
 * machine inside one transaction that locks the video and its step, and that
 * also sends or cancels the jobs it is about (TRD §6).
 */
export class PipelineService {
  constructor(
    private readonly db: Db,
    private readonly jobs: JobService,
    private readonly builders: Partial<
      Record<StepKind, InputBuilder>
    > = INPUT_BUILDERS,
  ) {
    jobs.onApproved((tx, videoId) => this.advance(tx, videoId));
  }

  /** Video locks are held. Lock steps before the queue, including paused and draft work. */
  async stopVideos(tx: Tx, ids: string[]) {
    await tx
      .select({ id: step.id })
      .from(step)
      .where(inArray(step.videoId, ids))
      .orderBy(step.id)
      .for("update");
    await this.jobs.stopVideos(tx, ids);
  }

  /** Applies a gate action to the latest version of a step; returns its video's id. */
  async gate(
    stepId: string,
    action: GateAction,
    by: By = "studio",
  ): Promise<string> {
    const after = await this.db.transaction(async (tx): Promise<After> => {
      const row = await this.current(
        tx,
        stepId,
        ({ kind, status }) =>
          ["approve", "regenerate"].includes(action.action) &&
          (kind === "thumbnail" ||
            (kind === "publish_pack" && status === "waiting_owner")),
      );
      const next = apply(row, { type: action.action });
      const done: After = { videoId: row.videoId };
      const record = (type: EventType, version = row.version) =>
        ownerDid(tx, { ...row, version }, type);
      if (
        action.action === "reject" ||
        (action.action === "edit" && stepsBefore("preview").includes(row.kind))
      )
        await this.jobs.stopPictures(tx, row.videoId);
      // The owner decides now. Another thumbnail or text says nothing about the film.
      if (!COVER_STEPS.includes(row.kind)) await clearCheck(tx, row.videoId);
      switch (action.action) {
        case "approve":
          notBroken(row);
          await tx
            .update(step)
            .set({ status: next.to })
            .where(eq(step.id, row.id));
          await markDownstreamStale(tx, row);
          await record("step_approved");
          return { ...done, ...(await this.advance(tx, row.videoId)) };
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
          return { ...done, ...(await this.advance(tx, row.videoId)) };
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
          await this.jobs.startStep(tx, id);
          if (by === "owner") await byHand(tx, row.videoId);
          return done;
        }
        case "reject":
          // Another step may be made beside this one: nobody needs it now.
          for (const other of await tx
            .select()
            .from(step)
            .where(
              and(
                eq(step.videoId, row.videoId),
                inArray(step.status, ["running", "paused_usage_limit"]),
              ),
            ))
            await this.stopJob(tx, other);
          await tx
            .update(video)
            .set({ status: "rejected" })
            .where(eq(video.id, row.videoId));
          await tx
            .update(step)
            .set({ comment: action.reason })
            .where(eq(step.id, row.id));
          // The other gate asks for nothing now either.
          await settleNotifications(tx, row.videoId);
          await record("video_rejected");
          return done;
      }
    });
    return this.finish(after);
  }

  /**
   * V12-99: what the owner asks of a thumbnail besides the gate's own actions.
   * Each makes a new version. A choice, and going on without one, need no job:
   * they are approved at once. Only a choice can be of an older version.
   */
  async thumbnail(
    stepId: string,
    action: ThumbnailAction,
    by: By = "studio",
  ): Promise<string> {
    const after = await this.db.transaction(async (tx): Promise<After> => {
      const { row, newest } = await this.known(tx, stepId, coverOnly);
      if (row.kind !== "thumbnail")
        throw new RejectedError(`the ${row.kind} step is no thumbnail`);
      if (action.action !== "choose") isLatest(row, newest);
      switch (action.action) {
        case "choose":
          return this.choose(tx, row, newest, action.option);
        case "title_card":
          apply(row, { type: "title_card" });
          return this.saveApproved(tx, row, row.input, { type: "title_card" });
        case "words": {
          const input = redrawn(row, action);
          // They are there already: only the choice is new.
          if (!input) return this.choose(tx, row, newest, action.option);
          apply(row, { type: "regenerate" });
          return this.makeOther(tx, row, null, input, by);
        }
        case "others": {
          apply(row, { type: "regenerate" });
          const { comment, variantsOf } = action;
          const fresh = await this.freshInput(tx, row, { another: true });
          const of =
            variantsOf === null
              ? undefined
              : agentIdeas(optionsOf(row))![variantsOf];
          const input: ThumbnailInput = {
            ...(fresh as ThumbnailInput),
            ...(of && { task: { type: "variants", of } }),
            comment: revisionComment({
              comment,
              open: [],
              previous: agentAnswer(row.kind, row.output),
            }),
          };
          return this.makeOther(tx, row, comment, input, by);
        }
      }
    });
    return this.finish(after);
  }

  /**
   * V13-3 (FR-PP-2): what the owner does with the texts of a pack. The film and the
   * cover stay, so it can be done after the video is posted too: what is
   * online does not change. A new version each time, which stands where the one before stood:
   * at its gate, or approved. A video that is done stays done.
   */
  async texts(
    stepId: string,
    action: PackTextsAction,
    by: By = "studio",
  ): Promise<string> {
    return this.db.transaction(async (tx) => {
      const { row, newest } = await this.known(tx, stepId, textsOnly);
      if (row.kind !== "publish_pack")
        throw new RejectedError(`the ${row.kind} step has no texts to post`);
      // After one that failed, the owner can still go on with the last good one.
      if (newest.id !== row.id && newest.status !== "failed")
        isLatest(row, newest);
      if (!["waiting_owner", "approved"].includes(row.status))
        throw new ConflictError(
          `the publish pack is ${row.status.replaceAll("_", " ")}`,
        );
      const { data: pack } = PublishPackOutput.safeParse(row.output);
      if (!pack) throw new RejectedError("this pack cannot be read");
      const { videoId } = row;
      const next = { ...row, version: newest.version + 1 };
      if (action.action === "save") {
        await notOnItsWay(tx, videoId, action.posts);
        const output = PublishPackOutput.safeParse({
          ...pack,
          posts: savedPosts(pack.posts, action.posts),
        });
        if (!output.success)
          throw new RejectedError(
            output.error.issues[0]!.message,
            output.error.issues,
          );
        if (isDeepStrictEqual(output.data, pack)) return videoId;
        await tx.insert(step).values({
          videoId,
          kind: row.kind,
          version: next.version,
          status: row.status,
          input: row.input,
          output: output.data,
        });
        // Not `ownerDid`: a gate that waits still asks for a yes.
        await recordEvent(tx, {
          type: "step_edited",
          actor: "owner",
          videoId,
          step: { kind: row.kind, version: next.version },
        });
        return videoId;
      }
      if (action.action === "write" && pack.posts[action.platform])
        throw new ConflictError(
          `there is a text for ${PLATFORM_LABELS[action.platform]} already`,
        );
      const { coverTitle, posts, hashtags, ctaKeyword } = pack;
      const input: PublishPackInput = {
        ...((await this.freshInput(tx, row, {
          another: true,
        })) as PublishPackInput),
        // The kept texts name the keyword of their own time.
        ctaKeyword,
        kept: {
          approved: row.status === "approved",
          texts: { coverTitle, posts, hashtags },
        },
        ...(action.action === "write" && { write: [action.platform] }),
      };
      const id = await newVersion(
        tx,
        { ...row, version: newest.version },
        null,
        input,
      );
      await ownerDid(tx, next, "step_regenerated");
      await this.jobs.startStep(tx, id);
      if (by === "owner") await byHand(tx, videoId);
      return videoId;
    });
  }

  /** The owner takes an option of `row`, whatever became of the versions since. */
  private async choose(
    tx: Tx,
    row: StepRow,
    newest: StepRow,
    option: number,
  ): Promise<After> {
    const made = optionsOf(row);
    const output = chosenBy(made, option);
    // Asked twice, as by two clicks: the pack is not made again for it.
    if (
      newest.status === "approved" &&
      isDeepStrictEqual(newest.output, output)
    )
      return { videoId: row.videoId };
    if (!(await imagesThere(tx, output)))
      throw new ConflictError(
        `the images of version ${row.version} are not stored any more`,
      );
    // Nobody needs what is being made now.
    if (["running", "paused_usage_limit"].includes(newest.status))
      await this.stopJob(tx, newest);
    else apply(newest, { type: "choose" });
    return this.saveApproved(tx, newest, row.input, output);
  }

  /** The owner's own version, approved: no job makes it. */
  private async saveApproved(
    tx: Tx,
    { videoId, kind, version }: StepRow,
    input: unknown,
    output: ThumbnailOutput,
  ): Promise<After> {
    const [saved] = await tx
      .insert(step)
      .values({
        videoId,
        kind,
        version: version + 1,
        status: "approved",
        input,
        output,
      })
      .returning();
    await markDownstreamStale(tx, saved!);
    await ownerDid(tx, saved!, "step_approved");
    return { videoId, ...(await this.advance(tx, videoId)) };
  }

  /** A new version for the worker to make. */
  private async makeOther(
    tx: Tx,
    row: StepRow,
    comment: string | null,
    input: ThumbnailInput,
    by: By,
  ): Promise<After> {
    const id = await newVersion(tx, row, comment, input);
    await ownerDid(
      tx,
      { ...row, version: row.version + 1 },
      "step_regenerated",
    );
    await this.jobs.startStep(tx, id);
    if (by === "owner") await byHand(tx, row.videoId);
    return { videoId: row.videoId };
  }

  /**
   * TRD §6: the owner retries a failed step; it runs again as a new version,
   * with the settings as they are now and what the owner asked for before.
   */
  async retry(stepId: string, by: By = "studio"): Promise<string> {
    const after = await this.db.transaction(async (tx) => {
      const row = await this.current(tx, stepId, coverOnly);
      apply(row, { type: "retry" });
      await this.startAgain(tx, row);
      if (by === "owner") await byHand(tx, row.videoId);
      await ownerDid(tx, { ...row, version: row.version + 1 }, "step_retried");
      return row;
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
      const row = await this.current(tx, stepId, coverOnly);
      // The film goes on without a thumbnail, and so do its pictures.
      if (row.kind !== "thumbnail")
        await this.jobs.stopPictures(tx, row.videoId);
      await this.stopJob(tx, row);
      await ownerDid(tx, row, "step_cancelled");
      return row;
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
    await this.db.transaction(async (tx) => {
      const { v, c } = await this.open(tx, videoId);
      const known = await latestVoice(tx, videoId);
      const row = known && (await this.current(tx, known.id));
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
      // The next take speaks with it, so a stale one is not kept.
      if (
        row?.status === "stale" &&
        !(spoken && sameSpeaker(spoken, voice, c.language))
      )
        await tx
          .update(step)
          .set({ keepable: false })
          .where(eq(step.id, row.id));
      const active = row?.status === "pending" || row?.status === "running";
      if (!active || (spoken && sameSpeaker(spoken, voice, c.language))) return;
      // Not in the queue yet: its job reads the input when it starts.
      if (row.status === "pending") {
        await tx
          .update(step)
          .set({ input: await this.freshInput(tx, row) })
          .where(eq(step.id, row.id));
        return;
      }
      await this.stopJob(tx, row);
      await this.startAgain(tx, row);
    });
  }

  /**
   * FR-PL-1: start every step that has all it needs approved and has not
   * started, or went stale and uses something that changed (FR-PL-6). A stale
   * one that would be made from the same things is approved again, as it is.
   * Once every step is approved the video is done, and takes the next free hour
   * of its channel (FR-PO-3). It is part of the
   * transaction that approves a step, or creates the video; the lock on the
   * video makes two approvals at one moment start the next step once. Nothing
   * starts for a video that waits for its hour (FR-PL-12, `StartService`).
   * A finished one stays finished: after another thumbnail only its pack is
   * made again (V12-99).
   */
  async advance(tx: Tx, videoId: string): Promise<Advanced> {
    const [v] = await tx
      .select()
      .from(video)
      .where(eq(video.id, videoId))
      .for("update");
    if (!v || v.status === "rejected" || waitsForItsHour(v)) return NOTHING;
    const finished = v.status === "done";
    const [c] = await tx
      .select()
      .from(channel)
      .where(eq(channel.id, v.channelId));
    const all = await tx.select().from(step).where(eq(step.videoId, videoId));
    const latest = new Map(latestSteps(all).map((row) => [row.kind, row]));
    if (finished && !latest.has("thumbnail")) return NOTHING;
    const kinds = stepsOf(all);
    // What it was drawn for changed: its drawings are for nothing (V12-62).
    for (const row of latest.values())
      if (row.status === "stale" && row.draft) await this.stopRuns(tx, row);
    const approved: InputContext["approved"] = {};
    const accounts = await accountsOf(tx, v.channelId);
    const context: InputContext = {
      video: v,
      channel: c!,
      approved,
      accounts,
    };
    const started: StepKind[] = [];
    for (const kind of kinds) {
      // A step it needs is still made, waits for the owner, failed or is paused.
      if (!stepsBefore(kind).every((k) => !kinds.includes(k) || approved[k]))
        continue;
      const row = latest.get(kind);
      if (
        (row?.status === "approved" &&
          !(kind === "voice" && (await voiceIsGone(tx, row, latest)))) ||
        (row?.status === "stale" && (await this.keep(tx, row, context)))
      ) {
        approved[kind] = { version: row.version, output: row.output };
        if (kind === "final" && !finished) {
          await keepDrawings(tx, v, approved);
          await keepSounds(tx, v, approved);
        }
        continue;
      }
      const build = this.builders[kind];
      if (!build || (row && !["approved", "stale"].includes(row.status)))
        continue;
      let input = built(kind, build, context);
      let owed: Awaited<ReturnType<typeof owedTo>> = [];
      if (row) {
        transition(row.status, {
          type: row.status === "stale" ? "rerun" : "regenerate",
        });
        // FR-PL-9: an earlier step was revised, this one follows. Its last
        // answer fitted the old input, so the agent does not get it.
        owed = await owedTo(tx, row);
        const open = [...(await openComments(tx, row)), ...owed];
        if (open.length > 0)
          input = withComment(input, revisionComment({ comment: null, open }));
        if (kind === "publish_pack") input = sameTexts(row, input) ?? input;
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
      // Its part of the repair: it is made anew, and keeps nothing of the one with the fault.
      if (owed.length > 0)
        await recordEvent(tx, {
          type: "step_regenerated",
          actor: "system",
          videoId,
          step: { kind, version: created!.version },
        });
      await this.jobs.startStep(tx, created!.id);
      if (kind === "preview" && c!.avatar?.presence !== "always")
        await this.jobs.pictures(tx, latest.get("voice")!, created!.id);
      started.push(kind);
    }
    if (finished || !kinds.every((kind) => approved[kind]))
      return { started, done: false };
    await tx.update(video).set({ status: "done" }).where(eq(video.id, videoId));
    await recordEvent(tx, { type: "video_done", actor: "system", videoId });
    const thenWaits = await planByItself(tx, v);
    if (!thenWaits) await planFinished(tx, v);
    await videoFinished(
      tx,
      videoId,
      approved.final?.output as CheckedFilm | undefined,
    );
    await thenWaits?.();
    return { started, done: true };
  }

  /**
   * FR-PL-6: approves a stale version again when it was approved, it would be
   * made from the same things now, the owner asked nothing of it since, and its
   * files are there. An edit by hand is such a version: it stays. False: it is
   * made again, as is anything that cannot be compared.
   */
  private async keep(
    tx: Tx,
    row: StepRow,
    context: InputContext,
  ): Promise<boolean> {
    const build = this.builders[row.kind];
    if (
      !row.keepable ||
      !build ||
      // An older format: the steps after it could not read it.
      !STEP_OUTPUTS[row.kind].safeParse(row.output).success ||
      !madeFromTheSame(row, usedNow(row, build, context)) ||
      (row.kind === "voice" && speaksAnother(row, context)) ||
      !(await filesLast(tx, row)) ||
      (await askedSince(tx, row)) ||
      (await owedTo(tx, row)).length > 0
    )
      return false;
    const { to } = transition(row.status, { type: "unchanged" });
    await tx
      .update(step)
      .set({ status: to, stale: false, keepable: false })
      .where(eq(step.id, row.id));
    await recordEvent(tx, {
      type: "step_kept",
      actor: "system",
      videoId: row.videoId,
      step: { kind: row.kind, version: row.version },
    });
    return true;
  }

  /**
   * Starts again what a stop or a lost job left behind: a step that runs, or is
   * paused, without a job; and a video in progress whose next step never
   * started. What waits, runs or failed as it should is not touched. Answers
   * the videos it changed, and those it could not repair. With `only`, one video.
   */
  async repair(only?: string): Promise<Repair[]> {
    const videos = await this.db
      .select({ id: video.id })
      .from(video)
      .innerJoin(channel, eq(channel.id, video.channelId))
      .where(
        and(
          or(eq(video.status, "in_progress"), coverUnderWay(this.db)),
          eq(channel.sample, false),
          isNull(channel.archivedAt),
          only ? eq(video.id, only) : undefined,
        ),
      )
      .orderBy(asc(video.createdAt));
    const repairs: Repair[] = [];
    for (const { id: videoId } of videos)
      try {
        const did = await this.db.transaction((tx) =>
          this.repairVideo(tx, videoId),
        );
        this.finish({ videoId, ...did });
        if (did.done || did.started.length > 0)
          repairs.push({ videoId, ...did });
      } catch (error) {
        repairs.push({ videoId, problem: reasonOf(error) });
      }
    return repairs;
  }

  private async repairVideo(tx: Tx, videoId: string): Promise<Advanced> {
    // Someone who holds it is moving it now, another repair pass included.
    const [v] = await tx
      .select({ status: video.status })
      .from(video)
      .where(eq(video.id, videoId))
      .for("update", { skipLocked: true });
    if (!v || v.status === "rejected") return NOTHING;
    const all = await tx
      .select({
        id: step.id,
        videoId: step.videoId,
        kind: step.kind,
        version: step.version,
        status: step.status,
        keepable: step.keepable,
        createdAt: step.createdAt,
        toDraw: sql<string[] | null>`${step.draft} -> 'toDraw'`,
      })
      .from(step)
      .where(eq(step.videoId, videoId));
    const steps = latestSteps(all);
    const kinds = stepsOf(all);
    const started: StepKind[] = [];
    for (const row of steps) {
      if (!needsJob(row.status)) continue;
      if (row.status === "pending") {
        const ready = stepsBefore(row.kind).every(
          (kind) =>
            !kinds.includes(kind) ||
            steps.some((s) => s.kind === kind && s.status === "approved"),
        );
        // An earlier step is still to be approved: this one follows it.
        if (!ready) continue;
        await this.renewInput(tx, row.id);
      }
      if (await this.jobs.restoreJob(tx, row)) started.push(row.kind);
    }
    // `advance` decides; this only spares it a video that waits, as it reads every output.
    if (!canMove(steps, kinds)) return { started, done: false };
    const next = await this.advance(tx, videoId);
    return { started: [...started, ...next.started], done: next.done };
  }

  /** A step that never started may be older than the steps now approved before it. */
  private async renewInput(tx: Tx, stepId: string): Promise<void> {
    const row = await lockStep(tx, stepId);
    const input = withComment(await this.freshInput(tx, row), askedIn(row));
    await tx.update(step).set({ input }).where(eq(step.id, row.id));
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

  /** Starts a new version of a step that is not running any more, with what the owner asked for. */
  private async startAgain(tx: Tx, row: StepRow): Promise<void> {
    const input = await this.freshInput(tx, row);
    const id = await newVersion(
      tx,
      row,
      row.comment,
      withComment(input, askedIn(row)),
    );
    await this.jobs.startStep(tx, id);
  }

  /** Ends a running step as `cancelled`; a worker that has its job must drop it. */
  private async stopJob(tx: Tx, row: StepRow): Promise<void> {
    const next = apply(row, { type: "cancel" });
    await tx
      .update(step)
      .set({ status: next.to, failure: CANCELLED })
      .where(eq(step.id, row.id));
    await this.stopRuns(tx, row);
  }

  /** The workers at work on the step stop. A job of it that waits is dropped when it is claimed. */
  private async stopRuns(tx: Tx, row: StepRow): Promise<void> {
    if (row.draft)
      await tx.update(step).set({ draft: null }).where(eq(step.id, row.id));
    for (const { jobId } of await endRuns(tx, { stepId: row.id }))
      await this.jobs.stop(tx, jobId);
  }

  /**
   * The step's input, built from the video and its channel as they are now,
   * and from the approved steps it needs: a newer approval of one would have
   * made this one stale (FR-PL-6).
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
    const approved: InputContext["approved"] = {};
    for (const { kind, version, output } of await tx
      .select()
      .from(step)
      .where(
        and(
          eq(step.videoId, row.videoId),
          eq(step.status, "approved"),
          inArray(step.kind, stepsBefore(row.kind)),
        ),
      )
      .orderBy(asc(step.version)))
      approved[kind] = { version, output };
    const accounts = await accountsOf(tx, now!.channel.id);
    const input = built(row.kind, build, { ...now!, approved, accounts });
    if (row.kind === "voice") return respoken(row.input, input, another);
    if (row.kind === "publish_pack" && !another)
      return sameTexts(row, input) ?? input;
    return row.kind === "thumbnail" && !another ? sameTask(row, input) : input;
  }

  /**
   * V14-7 (ADR-M26): makes the steps again that put a fault in the finished
   * film, and nothing else: what follows from them is `advance`'s, as for a
   * revision of the owner. Only with the permission of `startByItself`, which has
   * locked the video and counts the repair. Null: there is nothing to repair now.
   */
  async repairFault(
    may: MayStart<"repair">,
    videoId: string,
  ): Promise<Repaired | null> {
    may.use();
    const { tx } = may;
    const [v] = await tx.select().from(video).where(eq(video.id, videoId));
    const final = await atGate(tx, videoId);
    if (v?.status !== "in_progress" || !final) return null;
    const { redo, found } = final.faults;
    const all = await tx.select().from(step).where(eq(step.videoId, videoId));
    const latest = new Map(latestSteps(all).map((row) => [row.kind, row]));
    for (const kind of redo) {
      const row = latest.get(kind);
      if (!row || (kind !== "final" && row.status !== "approved"))
        throw new ConflictError(`the ${kind} step cannot be made again now`);
      apply(row, { type: "regenerate" });
      const comment = readsComments(kind)
        ? revisionComment({
            comment: null,
            open: [...(await openComments(tx, row)), ...toCorrect(final, kind)],
            previous: agentAnswer(kind, row.output),
          })
        : null;
      const input = withComment(
        await this.freshInput(tx, row, { another: true }),
        comment,
      );
      const id = await newVersion(tx, row, null, input);
      await recordEvent(tx, {
        type: "step_regenerated",
        actor: "system",
        videoId,
        step: { kind, version: row.version + 1 },
      });
      // The film with the fault cannot be approved while its repair is made.
      if (kind !== "final") await markDownstreamStale(tx, row);
      await this.jobs.startStep(tx, id);
    }
    // One that follows another of them gets its fault when it is its turn (`owedTo`).
    const steps = FilmRedo.options.filter((k) =>
      found.some((f) => f.redo === k),
    );
    return { title: v.title, steps, fault: found[0]!.what };
  }

  /** After the commit: tells the owner what only then is true. */
  private finish({ videoId, done }: After): string {
    if (done) this.jobs.emit({ type: "done", videoId });
    return videoId;
  }

  /**
   * Locks a video that can still change; its channel comes with it. With
   * `late`, a finished one can too, until it is posted (V12-99); with
   * `posted`, after that as well.
   */
  private async open(tx: Tx, videoId: string, late: Late = false) {
    const [found] = await tx
      .select({ v: video, c: channel })
      .from(video)
      .innerJoin(channel, eq(channel.id, video.channelId))
      .where(eq(video.id, videoId))
      .for("update", { of: video });
    if (!found) throw new NotFoundError(`unknown video ${videoId}`);
    notInSample(found.c);
    if (found.v.status === "done" && late) {
      if (found.c.archivedAt)
        throw new ConflictError("the channel is archived: restore it first");
      if (late !== "posted") await notPosted(tx, videoId);
    } else if (found.v.status !== "in_progress") throw closed(found.v.status);
    return found;
  }

  /** Locks the video and its step; only the latest version of a video in progress can change, or what `late` allows of a finished one. */
  private async current(
    tx: Tx,
    stepId: string,
    late?: (row: StepRow) => Late,
  ): Promise<StepRow> {
    const { row, newest } = await this.known(tx, stepId, late);
    isLatest(row, newest);
    return row;
  }

  /** The same for a step of any version, with the latest one of its kind. */
  private async known(
    tx: Tx,
    stepId: string,
    late?: (row: StepRow) => Late,
  ): Promise<{ row: StepRow; newest: StepRow }> {
    const row = await findStep(tx, stepId);
    if (!row) throw new NotFoundError(`unknown step ${stepId}`);
    if (!isStepOn(row.kind))
      throw new ConflictError(
        `this version of the Studio has no ${STEP_LABELS[row.kind].toLowerCase()} step`,
      );
    await this.open(tx, row.videoId, late?.(row));
    const [newest] = await tx
      .select()
      .from(step)
      .where(and(eq(step.videoId, row.videoId), eq(step.kind, row.kind)))
      .orderBy(desc(step.version))
      .limit(1);
    return { row, newest: newest! };
  }
}

/** No yes gets past a broken film (FR-AP-3): it would be posted. */
function notBroken({ kind, output }: StepRow): void {
  const breaks = kind === "final" && (output as CheckedFilm | null)?.broken;
  if (breaks && breaks.length > 0)
    throw new ConflictError(brokenBecause(breaks));
}

function isLatest(row: StepRow, newest: StepRow): void {
  if (newest.version !== row.version)
    throw new ConflictError(
      `version ${row.version} of the ${row.kind} step is not the latest (${newest.version})`,
    );
}

/** What another thumbnail of a finished video makes again (V12-99). */
const COVER_STEPS: readonly StepKind[] = ["thumbnail", "publish_pack"];
/** How late a finished video can still change: not, until it is posted, or after that too. */
type Late = boolean | "posted";
const textsOnly = ({ kind }: StepRow): Late =>
  kind === "publish_pack" && "posted";
/** A pack that keeps its texts changes no post: it can be stopped and tried again after one is out. */
const coverOnly = ({ kind, input }: StepRow): Late =>
  PublishPackInput.safeParse(kind === "publish_pack" && input).data?.kept
    ? "posted"
    : COVER_STEPS.includes(kind);

/** Where the channel has an account: its packs get a text for each. */
const accountsOf = async (tx: Tx, channelId: string) =>
  (
    await tx
      .select({ platform: account.platform })
      .from(account)
      .where(eq(account.channelId, channelId))
  ).map((a) => a.platform);

/** What is being published now no longer follows a text saved here. Before that, the platform gets the new one (FR-PO-5). */
async function notOnItsWay(
  tx: Tx,
  videoId: string,
  posts: Partial<Posts>,
): Promise<void> {
  const going = await tx
    .select({ platform: post.platform })
    .from(post)
    .where(
      and(
        eq(post.videoId, videoId),
        isNull(post.postedAt),
        eq(post.state, "sending"),
      ),
    );
  const [on] = going.filter((p) => posts[p.platform]);
  if (on)
    throw new ConflictError(
      `This video is already on its way to ${PLATFORM_LABELS[on.platform]}, so its text there cannot change now.`,
    );
}

/** A finished video whose new thumbnail, or the pack for it, is not there yet. */
const coverUnderWay = (db: Db) =>
  isStepOn("thumbnail")
    ? and(
        eq(video.status, "done"),
        sql`exists (${db
          .select({ n: sql`1` })
          .from(step)
          .where(
            and(
              eq(step.videoId, video.id),
              inArray(step.kind, [...COVER_STEPS]),
              inArray(step.status, [
                "pending",
                "running",
                "paused_usage_limit",
                "stale",
              ]),
              sql`not exists (select 1 from ${step} newer where newer.video_id = ${step.videoId} and newer.kind = ${step.kind} and newer.version > ${step.version})`,
            ),
          )})`,
      )
    : undefined;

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

/** A step's input, or why the approved steps cannot give one. */
function built(
  kind: StepKind,
  build: InputBuilder,
  context: InputContext,
): unknown {
  try {
    return build(context);
  } catch (error) {
    if (!(error instanceof OldFormatError)) throw error;
    const [next, old] = [kind, error.kind].map((k) =>
      STEP_LABELS[k].toLowerCase(),
    );
    throw new RejectedError(
      `the ${next} cannot be made: the ${old} is in the format of an older Studio. Make the ${old} again first`,
    );
  }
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

/**
 * What a stale step would be made from now, to compare. The voice that speaks
 * is a setting, but decides whether the script's moods are read: the take is
 * compared as its own voice reads the script. The research reads the topic from
 * the video, where an edit of the topic step does not reach.
 */
function usedNow(
  row: StepRow,
  build: InputBuilder,
  context: InputContext,
): unknown {
  if (row.kind === "voice") {
    const voice = VoiceInput.safeParse(row.input).data?.voice;
    if (!voice) return undefined;
    context = { ...context, video: { ...context.video, voice } };
  }
  const now = built(row.kind, build, context);
  return row.kind === "research"
    ? { ...(now as object), ...(context.approved.topic!.output as object) }
    : now;
}

/** FR-PL-6: whether a version uses nothing that changed; a thumbnail, only through its chosen option. */
function madeFromTheSame(row: StepRow, now: unknown): boolean {
  if (row.kind !== "thumbnail") return usesTheSame(row.kind, row.input, now);
  const made = ThumbnailInput.safeParse(row.input).data;
  return (
    !!made &&
    thumbnailFits(
      ThumbnailOutput.parse(row.output),
      made,
      now as ThumbnailInput,
    )
  );
}

/** Whether the owner gave the video a voice of its own (FR-VO-11) that is not the one of this take. */
function speaksAnother(row: StepRow, { video, channel }: InputContext) {
  const spoken = VoiceInput.safeParse(row.input).data?.voice;
  return (
    !!video.voice &&
    !(spoken && sameSpeaker(spoken, video.voice, channel.language))
  );
}

/** Whether every file a version names is still there, and will be for `KEPT_FILES_LAST_MS`. */
async function filesLast(tx: Tx, row: StepRow): Promise<boolean> {
  const ids = [...new Set(outputAssetIds(row.output))];
  if (ids.length === 0) return true;
  const [there] = await tx
    .select({ n: count() })
    .from(asset)
    .where(
      and(
        inArray(asset.id, ids),
        or(
          isNull(asset.expiresAt),
          gt(asset.expiresAt, new Date(Date.now() + KEPT_FILES_LAST_MS)),
        ),
      ),
    );
  return there!.n === ids.length;
}

/**
 * An approved take that a preview is about to read and cannot: its file is
 * deleted or soon will be (TRD §9), or it is in the format of an older Studio. A
 * new storyboard no longer has it spoken again, so this does.
 */
async function voiceIsGone(
  tx: Tx,
  voice: StepRow,
  latest: ReadonlyMap<StepKind, StepRow>,
): Promise<boolean> {
  const preview = latest.get("preview");
  return (
    (!preview || preview.status === "stale") &&
    (!STEP_OUTPUTS.voice.safeParse(voice.output).success ||
      !(await filesLast(tx, voice)))
  );
}

/**
 * Whether a comment the step's agent reads (FR-PL-9) is still open and was
 * not given to this version. An edit by hand answers those that were there.
 */
async function askedSince(tx: Tx, row: StepRow): Promise<boolean> {
  const open = await openComments(tx, row);
  if (open.some((c) => c.updatedAt > row.createdAt)) return true;
  const read = new Set(askedIn(row)?.split("\n"));
  if (open.every((c) => read.has(commentLine(c)))) return false;
  const edits = await tx
    .select({ id: event.id })
    .from(event)
    .where(
      and(
        eq(event.type, "step_edited"),
        eq(event.videoId, row.videoId),
        eq(event.stepKind, row.kind),
        eq(event.stepVersion, row.version),
      ),
    )
    .limit(1);
  return edits.length === 0;
}

/** What a check found in this film that `kind` has to correct, as its agent reads it (FR-AP-3). */
function toCorrect(final: Pick<StepRow, "input" | "output">, kind: StepKind) {
  const its = filmFaults(final.output as CheckedFilm)?.found.filter(
    (f) => f.redo === kind,
  );
  if (!its?.length || !readsComments(kind)) return [];
  const film = FinalInput.safeParse(final.input).data;
  const shown =
    film && composeStoryboard(film.plan, film.script, film.voice).storyboard;
  return its.map(({ atMs, what }) => ({
    atMs,
    text: `A check of the finished film found a fault here. Correct it: ${what}`,
    context: commentContext(shown, atMs),
  }));
}

/**
 * The faults a repair left to a later step, whose own turn comes when the step
 * before it is made (ADR-M26): those of the last film, while that was made
 * from this very version. Only while a repair is under way.
 */
async function owedTo(tx: Tx, row: StepRow) {
  if (!readsComments(row.kind)) return [];
  const check = (await checksOf(tx, [row.videoId])).get(row.videoId);
  if (!check?.repairs) return [];
  const [final] = await tx
    .select()
    .from(step)
    .where(and(eq(step.videoId, row.videoId), eq(step.kind, "final")))
    .orderBy(desc(step.version))
    .limit(1);
  return final && row.createdAt < final.createdAt
    ? toCorrect(final, row.kind)
    : [];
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
      updatedAt: videoComment.updatedAt,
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
