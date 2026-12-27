import {
  CommentCreate,
  CommentUpdate,
  StartAtUpdate,
  VideoCreate,
} from "@media/schema";
import type { FastifyInstance } from "fastify";
import { RejectedError } from "../errors.js";
import type { StartService } from "../pipeline/starts.js";
import type { VideoService } from "../videos/service.js";
import { need } from "./errors.js";
import { uuidParam } from "./worker.js";

/** Starting a video from a manual topic (FR-TP-1) reading it back with its steps, and the comments on it (FR-PL-9), which answer with the video. */
export function registerVideoRoutes(
  app: FastifyInstance,
  deps: { videos: VideoService | undefined; starts: StartService | undefined },
): void {
  const videos = (): VideoService =>
    need(deps.videos, "the database and the job queue");

  app.post("/api/videos", async (request, reply) => {
    const body = VideoCreate.safeParse(request.body);
    if (!body.success)
      throw new RejectedError("invalid video", body.error.issues);
    return reply.code(201).send(await videos().create(body.data));
  });
  app.get<{ Params: { id: string } }>(
    "/api/videos/:id",
    { preHandler: uuidParam },
    async (request) => videos().get(request.params.id),
  );
  // FR-PL-12: a video that waits for its hour. Each answers with the video.
  const starts = (): StartService =>
    need(deps.starts, "the database and the job queue");
  type ById = { Params: { id: string } };
  const opts = { preHandler: uuidParam };
  app.delete<ById>("/api/videos/:id", opts, async (request, reply) => {
    await videos().remove(request.params.id);
    return reply.code(204).send();
  });
  app.post<ById>("/api/videos/:id/start", opts, async ({ params: { id } }) => {
    await starts().now(id);
    return videos().get(id);
  });
  app.put<ById>("/api/videos/:id/start-at", opts, async (request) => {
    const { id } = request.params;
    const body = StartAtUpdate.safeParse(request.body);
    if (!body.success)
      throw new RejectedError("invalid start", body.error.issues);
    await starts().move(id, body.data.startAt);
    return videos().get(id);
  });
  app.post<ById>(
    "/api/videos/:id/discard",
    opts,
    async ({ params: { id } }) => {
      await starts().discard(id);
      return videos().get(id);
    },
  );
  app.post<{ Params: { id: string } }>(
    "/api/steps/:id/comments",
    { preHandler: uuidParam },
    async (request, reply) => {
      const body = CommentCreate.safeParse(request.body);
      if (!body.success)
        throw new RejectedError("invalid comment", body.error.issues);
      const id = await videos().comment(request.params.id, body.data);
      return reply.code(201).send(await videos().get(id));
    },
  );
  app.patch<{ Params: { id: string } }>(
    "/api/comments/:id",
    { preHandler: uuidParam },
    async (request) => {
      const body = CommentUpdate.safeParse(request.body);
      if (!body.success)
        throw new RejectedError("invalid comment", body.error.issues);
      return videos().get(
        await videos().updateComment(request.params.id, body.data),
      );
    },
  );
  app.delete<{ Params: { id: string } }>(
    "/api/comments/:id",
    { preHandler: uuidParam },
    async (request) =>
      videos().get(await videos().deleteComment(request.params.id)),
  );
}
