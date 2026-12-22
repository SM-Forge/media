import {
  STEP_KINDS,
  type ResearchInput,
  type Video,
  type VideoCreate,
  type VideoDetail,
} from "@media/schema";
import { asc, eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { channel, step, video } from "../db/schema.js";
import { ConflictError, NotFoundError, RejectedError } from "../errors.js";
import type { JobService } from "../jobs/service.js";

type VideoRow = typeof video.$inferSelect;
type StepRow = typeof step.$inferSelect;

const toVideo = (row: VideoRow): Video => ({
  id: row.id,
  channelId: row.channelId,
  title: row.title,
  topic: row.topic,
  status: row.status,
  createdAt: row.createdAt.toISOString(),
});

const toStep = (row: StepRow): VideoDetail["steps"][number] => ({
  id: row.id,
  videoId: row.videoId,
  kind: row.kind,
  version: row.version,
  status: row.status,
  modeOverride: row.modeOverride,
  input: row.input,
  output: row.output,
  comment: row.comment,
  rationale: row.rationale,
  stale: row.stale,
});

/**
 * Starting a video (PRD FR-TP-1, FR-PL-1). The owner's manual topic is the
 * `topic` step: a gate with no job (TRD §6), approved by being entered. The
 * `research` step gets everything its job needs from the channel (language,
 * agent order), so the worker never reads the database.
 */
export class VideoService {
  constructor(
    private readonly db: Db,
    private readonly jobs: JobService,
  ) {}

  async create(input: VideoCreate): Promise<Video> {
    const { created, researchStepId } = await this.db.transaction(
      async (tx) => {
        const [c] = await tx
          .select({
            language: channel.language,
            agentOrder: channel.agentOrder,
            archivedAt: channel.archivedAt,
          })
          .from(channel)
          .where(eq(channel.id, input.channelId))
          .for("share");
        if (!c) throw new RejectedError(`unknown channel ${input.channelId}`);
        if (c.archivedAt)
          throw new ConflictError("the channel is archived: restore it first");
        const [created] = await tx
          .insert(video)
          .values({
            channelId: input.channelId,
            title: input.title,
            topic: input.topic,
          })
          .returning();
        await tx.insert(step).values({
          videoId: created!.id,
          kind: "topic",
          version: 1,
          status: "approved",
          output: { title: input.title, topic: input.topic },
        });
        const research: ResearchInput = {
          title: input.title,
          topic: input.topic,
          language: c.language,
          agentOrder: c.agentOrder,
          comment: null,
        };
        const [r] = await tx
          .insert(step)
          .values({
            videoId: created!.id,
            kind: "research",
            version: 1,
            input: research,
          })
          .returning({ id: step.id });
        return { created: created!, researchStepId: r!.id };
      },
    );
    await this.jobs.enqueueStep(researchStepId);
    return toVideo(created);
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
    return { ...toVideo(row), steps: steps.map(toStep) };
  }
}
