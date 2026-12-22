import { VideoCreate } from "@media/schema";
import type { FastifyInstance } from "fastify";
import { RejectedError } from "../errors.js";
import type { VideoService } from "../videos/service.js";
import { need } from "./errors.js";
import { uuidParam } from "./worker.js";

/** Starting a video from a manual topic (FR-TP-1) and reading it back with its steps. */
export function registerVideoRoutes(
  app: FastifyInstance,
  deps: { videos: VideoService | undefined },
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
}
