import { GateAction, StepModeUpdate } from "@media/schema";
import type { FastifyInstance } from "fastify";
import { RejectedError } from "../errors.js";
import type { PipelineService } from "../pipeline/service.js";
import type { VideoService } from "../videos/service.js";
import { need } from "./errors.js";
import { uuidParam } from "./worker.js";

/** Gate actions (FR-PL-3), retries of failed steps, cancelling a job (FR-PL-10), a step's own mode (FR-PL-4), and version diffs (FR-PL-7). Each action answers with the updated video. */
export function registerStepRoutes(
  app: FastifyInstance,
  deps: {
    pipeline: PipelineService | undefined;
    videos: VideoService | undefined;
  },
): void {
  const pipeline = (): PipelineService =>
    need(deps.pipeline, "the database and the job queue");
  const videos = (): VideoService =>
    need(deps.videos, "the database and the job queue");
  const opts = { preHandler: uuidParam };

  app.post<{ Params: { id: string } }>(
    "/api/steps/:id/gate",
    opts,
    async (request) => {
      const action = GateAction.safeParse(request.body);
      if (!action.success)
        throw new RejectedError("invalid gate action", action.error.issues);
      return videos().get(
        await pipeline().gate(request.params.id, action.data),
      );
    },
  );
  app.post<{ Params: { id: string } }>(
    "/api/steps/:id/retry",
    opts,
    async (request) => videos().get(await pipeline().retry(request.params.id)),
  );
  app.post<{ Params: { id: string } }>(
    "/api/steps/:id/cancel",
    opts,
    async (request) => videos().get(await pipeline().cancel(request.params.id)),
  );
  app.put<{ Params: { id: string } }>(
    "/api/steps/:id/mode",
    opts,
    async (request) => {
      const body = StepModeUpdate.safeParse(request.body);
      if (!body.success)
        throw new RejectedError("invalid step mode", body.error.issues);
      return videos().get(
        await pipeline().setMode(request.params.id, body.data.mode),
      );
    },
  );
  app.get<{ Params: { id: string } }>(
    "/api/steps/:id/diff",
    opts,
    async (request) => pipeline().diff(request.params.id),
  );
}
