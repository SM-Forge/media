import {
  isCommentable,
  isStepOn,
  ONE_YES_STEPS,
  SET_HOUR_MODES,
  STEP_KINDS,
  type CommentCreate,
  type CommentUpdate,
  type Video,
  type VideoCreate,
  type VideoDetail,
} from "@media/schema";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { MayStart } from "../autopilot/start.js";
import { recordEvent } from "../activity/events.js";
import { recordVideoHistory } from "../trends/history.js";
import type { Db } from "../db/client.js";
import { stepsOf } from "../domain/index.js";
import { exclusiveFiles } from "./delete.js";
import type { Tx } from "../pipeline/steps.js";
import { queueDeletion, type AssetService } from "../storage/assets.js";
import {
  post,
  channel,
  step,
  trendTopic,
  video,
  videoComment,
} from "../db/schema.js";
import { ConflictError, NotFoundError, RejectedError } from "../errors.js";
import type { PipelineService } from "../pipeline/service.js";
import { hourToStart } from "../pipeline/starts.js";
import { notInSample } from "../samples/guard.js";

type VideoRow = typeof video.$inferSelect;
type StepRow = typeof step.$inferSelect;

const toVideo = (row: VideoRow): Video => ({
  id: row.id,
  channelId: row.channelId,
  title: row.title,
  topic: row.topic,
  status: row.status,
  createdAt: row.createdAt.toISOString(),
  startAt: row.startAt?.toISOString() ?? null,
  startedAt: row.startedAt?.toISOString() ?? null,
});

const toStep = (row: StepRow): VideoDetail["steps"][number] => ({
  id: row.id,
  videoId: row.videoId,
  kind: row.kind,
  version: row.version,
  status: row.status,
  input: row.input,
  output: row.output,
  comment: row.comment,
  rationale: row.rationale,
  stale: row.stale,
  failure: row.failure ?? null,
  createdAt: row.createdAt.toISOString(),
});

/**
 * Starting a video (PRD FR-TP-1, FR-PL-1). The owner's manual topic is the
 * `topic` step: a gate with no job (TRD §6), approved by being entered. The
 * pipeline then builds the `research` step from the channel (language,
 * agent order), so the worker never reads the database.
 */
export class VideoService {
  constructor(
    private readonly db: Db,
    private readonly pipeline: PipelineService,
    private readonly assets?: AssetService,
  ) {}

  async remove(id: string): Promise<void> {
    const keys = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ sample: channel.sample })
        .from(video)
        .innerJoin(channel, eq(video.channelId, channel.id))
        .where(eq(video.id, id))
        .for("update", { of: video });
      if (!row) throw new NotFoundError("This video has been deleted.");
      notInSample(row);
      const posts = await tx
        .select({ postedAt: post.postedAt })
        .from(post)
        .where(eq(post.videoId, id));
      if (posts.some((p) => p.postedAt))
        throw new ConflictError(
          "This video was marked as posted and cannot be deleted.",
        );
      if (posts.length)
        throw new ConflictError(
          "Take this video off the calendar before deleting it.",
        );
      return this.deleteMany(tx, [id]);
    });
    await this.assets?.removeCommitted(keys);
  }

  /** Caller owns the transaction and the calendar policy. Remove objects only after commit. */
  async deleteMany(tx: Tx, ids: string[]): Promise<string[]> {
    const rows = await tx
      .select({ id: video.id, channelId: video.channelId })
      .from(video)
      .where(inArray(video.id, ids))
      .orderBy(video.id)
      .for("update");
    if (!rows.length) return [];
    const locked = rows.map((r) => r.id);
    await this.pipeline.stopVideos(tx, locked);
    const files = await exclusiveFiles(tx, locked);
    // While the topics still point at their videos.
    for (const videoId of locked)
      await recordVideoHistory(tx, videoId, {
        kind: "video_deleted",
        actor: "owner",
      });
    await tx.delete(video).where(inArray(video.id, locked));
    for (const row of rows)
      await recordEvent(tx, {
        type: "video_deleted",
        actor: "owner",
        channelId: row.channelId,
      });
    return queueDeletion(tx, files);
  }

  /** The owner starts a video. The Autopilot never comes here: `makeByItself`. */
  async create(input: VideoCreate, topicId?: string): Promise<Video> {
    const startAt = input.startAt ? hourToStart(input.startAt) : null;
    const created = await this.db.transaction(async (tx) => {
      const [c] = await tx
        .select({ archivedAt: channel.archivedAt, sample: channel.sample })
        .from(channel)
        .where(eq(channel.id, input.channelId))
        .for("share");
      if (!c) throw new RejectedError(`unknown channel ${input.channelId}`);
      notInSample(c);
      if (c.archivedAt)
        throw new ConflictError("the channel is archived: restore it first");
      return this.add(tx, input, {
        actor: "owner",
        topicId,
        // FR-PL-12: what is made while the owner sleeps stops only at its final.
        set: startAt ? { startAt, modes: SET_HOUR_MODES } : {},
      });
    });
    return toVideo(created);
  }

  /**
   * A video the Autopilot starts now, with the permission of `startByItself`
   * and in its transaction. One permission is good for one video. A topic is taken with it: one that has a video
   * already is refused, and then nothing has started.
   */
  async makeByItself(
    may: MayStart<"video">,
    input: Pick<VideoCreate, "title" | "topic"> & {
      topicId?: string | undefined;
      /** Which steps wait for the owner; without one, as the channel says. */
      modes?: VideoRow["modes"];
    },
  ): Promise<Video> {
    may.use();
    const { tx, channelId } = may;
    const { topicId } = input;
    // The one yes stands for these gates (ADR-M27).
    const modes = { ...input.modes, ...ONE_YES_STEPS };
    if (topicId) {
      const taken = await tx
        .update(trendTopic)
        .set({ status: "used" })
        .where(
          and(
            eq(trendTopic.id, topicId),
            eq(trendTopic.channelId, channelId),
            eq(trendTopic.status, "new"),
          ),
        )
        .returning({ id: trendTopic.id });
      if (taken.length === 0)
        throw new ConflictError("a video was already made from this topic");
    }
    return toVideo(
      await this.add(
        tx,
        { ...input, channelId },
        { actor: "system", topicId, set: { modes } },
      ),
    );
  }

  /** The caller holds the channel's row. */
  private async add(
    tx: Tx,
    {
      channelId,
      title,
      topic,
    }: Pick<VideoCreate, "channelId" | "title" | "topic">,
    {
      actor,
      topicId,
      set,
    }: {
      actor: "owner" | "system";
      topicId: string | undefined;
      set: Pick<typeof video.$inferInsert, "startAt" | "modes">;
    },
  ): Promise<VideoRow> {
    const [created] = await tx
      .insert(video)
      .values({ channelId, title, topic, ...set })
      .returning();
    // Publish the link with the video. A deletion can then only see both,
    // and the FK clears the link without changing the topic's used status.
    if (topicId)
      await tx
        .update(trendTopic)
        .set({ videoId: created!.id })
        .where(eq(trendTopic.id, topicId));
    await tx.insert(step).values({
      videoId: created!.id,
      kind: "topic",
      version: 1,
      status: "approved",
      output: { title, topic },
    });
    await recordEvent(tx, {
      type: "video_created",
      actor,
      videoId: created!.id,
      data: set.startAt ? { plannedAt: set.startAt.toISOString() } : {},
    });
    // The research step is built from the channel and queued like every later
    // step; with an hour to wait for, nothing starts yet.
    await this.pipeline.advance(tx, created!.id);
    return created!;
  }

  /** FR-PL-9: a comment at a time of a preview or a final; returns its video's id. */
  async comment(stepId: string, input: CommentCreate): Promise<string> {
    const [row] = await this.db
      .select({
        videoId: step.videoId,
        kind: step.kind,
        output: step.output,
        status: video.status,
      })
      .from(step)
      .innerJoin(video, eq(video.id, step.videoId))
      .where(eq(step.id, stepId));
    if (!row) throw new NotFoundError(`unknown step ${stepId}`);
    if (!isCommentable(row.kind) || row.output === null)
      throw new RejectedError(
        "comments are left on a preview or a final that plays",
      );
    // No revision can follow, so nobody would read it.
    if (row.status !== "in_progress")
      throw new ConflictError(`the video is ${row.status}`);
    await this.db
      .insert(videoComment)
      .values({ videoId: row.videoId, stepId, ...input });
    return row.videoId;
  }

  async updateComment(
    id: string,
    { text, resolved }: CommentUpdate,
  ): Promise<string> {
    const [row] = await this.db
      .update(videoComment)
      .set({
        ...(text === undefined ? {} : { text }),
        ...(resolved === undefined
          ? {}
          : { resolvedAt: resolved ? new Date() : null }),
      })
      .where(eq(videoComment.id, id))
      .returning({ videoId: videoComment.videoId });
    if (!row) throw new NotFoundError(`unknown comment ${id}`);
    return row.videoId;
  }

  async deleteComment(id: string): Promise<string> {
    const [row] = await this.db
      .delete(videoComment)
      .where(eq(videoComment.id, id))
      .returning({ videoId: videoComment.videoId });
    if (!row) throw new NotFoundError(`unknown comment ${id}`);
    return row.videoId;
  }

  async get(id: string): Promise<VideoDetail> {
    const [row] = await this.db.select().from(video).where(eq(video.id, id));
    if (!row) throw new NotFoundError(`unknown video ${id}`);
    const steps = await this.db
      .select()
      .from(step)
      .where(eq(step.videoId, id))
      .orderBy(asc(step.version));
    steps.sort(
      (a, b) => STEP_KINDS.indexOf(a.kind) - STEP_KINDS.indexOf(b.kind),
    );
    const comments = await this.db
      .select({
        comment: videoComment,
        kind: step.kind,
        version: step.version,
      })
      .from(videoComment)
      .innerJoin(step, eq(step.id, videoComment.stepId))
      .where(eq(videoComment.videoId, id))
      .orderBy(asc(videoComment.atMs), asc(videoComment.createdAt));
    const without =
      !steps.some((s) => s.kind === "thumbnail") &&
      (row.status !== "in_progress" || !stepsOf(steps).includes("thumbnail"));
    return {
      ...toVideo(row),
      ...(isStepOn("thumbnail") && without && { noThumbnailStep: true }),
      modes: row.modes,
      voice: row.voice && {
        config: row.voice,
        versionId: row.voiceVersionId,
      },
      steps: steps.map(toStep),
      comments: comments.map(({ comment: c, kind, version }) => ({
        id: c.id,
        kind,
        version,
        atMs: c.atMs,
        text: c.text,
        context: c.context,
        resolved: c.resolvedAt !== null,
        createdAt: c.createdAt.toISOString(),
      })),
    };
  }
}
