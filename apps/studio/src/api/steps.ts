import {
  isStepOn,
  GateAction,
  PackTextsAction,
  StepKind,
  StepModeUpdate,
  ThumbnailAction,
  VideoVoiceUpdate,
} from "@media/schema";
import type { FastifyInstance } from "fastify";
import { byHand } from "../autopilot/stop.js";
import type { Db } from "../db/client.js";
import { RejectedError } from "../errors.js";
import type { PipelineService } from "../pipeline/service.js";
import type { Sending } from "../posting/sending.js";
import type { VideoService } from "../videos/service.js";
import { need, parse } from "./errors.js";
import { uuidParam } from "./worker.js";

/** Gate actions (FR-PL-3), the thumbnail's own actions (V12-99), the texts of a pack (V13-3), retries of failed steps, cancelling a job (FR-PL-10), a video's own mode for a step (FR-PL-4) and voice (FR-VO-11), and version diffs (FR-PL-7). Each action answers with the updated video. */
export function registerStepRoutes(
  app: FastifyInstance,
  deps: {
    pipeline: PipelineService | undefined;
    videos: VideoService | undefined;
    /** What a platform has already follows a new text, and a video that is rejected. */
    sending?: Sending | undefined;
    db: Db | undefined;
  },
): void {
  const pipeline = (): PipelineService =>
    need(deps.pipeline, "the database and the job queue");
  const videos = (): VideoService =>
    need(deps.videos, "the database and the job queue");
  const opts = { preHandler: uuidParam };
  const settled = async (videoId: string) => {
    await deps.sending?.settle({ videoId });
    return videos().get(videoId);
  };

  /**
   * The owner has just had something made by hand: a Stop from before does not
   * hold this video any more (ADR-M25). A yes is no start: it is kept, and the
   * video goes on when the owner ends the Stop.
   */
  const started = async (videoId: string) => {
    await byHand(need(deps.db, "the database"), videoId);
    return videoId;
  };

  app.post<{ Params: { id: string } }>(
    "/api/steps/:id/gate",
    opts,
    async (request) => {
      const action = GateAction.safeParse(request.body);
      if (!action.success)
        throw new RejectedError("invalid gate action", action.error.issues);
      const videoId = await pipeline().gate(request.params.id, action.data);
      if (action.data.action === "regenerate") await started(videoId);
      return settled(videoId);
    },
  );
  app.post<{ Params: { id: string } }>(
    "/api/steps/:id/thumbnail",
    opts,
    async (request) => {
      const action = parse(
        ThumbnailAction,
        request.body,
        "invalid thumbnail action",
      );
      const videoId = await pipeline().thumbnail(request.params.id, action);
      if (action.action === "words" || action.action === "others")
        await started(videoId);
      return videos().get(videoId);
    },
  );
  app.post<{ Params: { id: string } }>(
    "/api/steps/:id/texts",
    opts,
    async (request) => {
      const action = parse(PackTextsAction, request.body, "invalid texts");
      const videoId = await pipeline().texts(request.params.id, action);
      if (action.action !== "save") await started(videoId);
      return settled(videoId);
    },
  );
  app.post<{ Params: { id: string } }>(
    "/api/steps/:id/retry",
    opts,
    async (request) =>
      videos().get(await started(await pipeline().retry(request.params.id))),
  );
  app.post<{ Params: { id: string } }>(
    "/api/steps/:id/cancel",
    opts,
    async (request) => videos().get(await pipeline().cancel(request.params.id)),
  );
  app.put<{ Params: { id: string; kind: string } }>(
    "/api/videos/:id/modes/:kind",
    opts,
    async (request) => {
      const { id } = request.params;
      const kind = StepKind.refine(isStepOn).safeParse(request.params.kind);
      const body = StepModeUpdate.safeParse(request.body);
      if (!kind.success || !body.success)
        throw new RejectedError(
          "invalid step mode",
          (kind.error ?? body.error)?.issues,
        );
      await pipeline().setMode(id, kind.data, body.data.mode);
      return videos().get(id);
    },
  );
  app.put<{ Params: { id: string } }>(
    "/api/videos/:id/voice",
    opts,
    async (request) => {
      const { id } = request.params;
      const body = parse(VideoVoiceUpdate, request.body, "invalid voice");
      await pipeline().setVoice(id, body.choice);
      return videos().get(id);
    },
  );
  app.get<{ Params: { id: string } }>(
    "/api/steps/:id/diff",
    opts,
    async (request) => pipeline().diff(request.params.id),
  );
}
