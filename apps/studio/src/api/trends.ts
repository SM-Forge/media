import {
  DiscoveryPreferences,
  Id,
  TopicDetailQuery,
  TopicLibraryQuery,
  TopicVideo,
} from "@media/schema";
import type { FastifyInstance } from "fastify";
import { NotFoundError, RejectedError } from "../errors.js";
import type { TopicLibrary } from "../trends/library.js";
import type { DiscoveryService } from "../trends/preferences.js";
import type { TrendService } from "../trends/service.js";
import type { VideoService } from "../videos/service.js";
import { need, parse } from "./errors.js";
import { uuidParam } from "./worker.js";

/** Trend discovery (PRD FR-TP-2): a channel's topics, scan now, dismiss and take it back, make a video. */
export function registerTrendRoutes(
  app: FastifyInstance,
  deps: {
    trends: TrendService | undefined;
    discovery: DiscoveryService | undefined;
    videos: VideoService | undefined;
    library: TopicLibrary | undefined;
  },
): void {
  const trends = (): TrendService =>
    need(deps.trends, "the database and the job queue");
  type ById = { Params: { id: string } };
  const opts = { preHandler: uuidParam };

  const discovery = (): DiscoveryService =>
    need(deps.discovery, "the database");
  app.get<ById>("/api/channels/:id/discovery", opts, async (request) =>
    discovery().get(request.params.id),
  );
  app.put<ById>("/api/channels/:id/discovery", opts, async (request) => {
    const body = DiscoveryPreferences.safeParse(request.body);
    if (!body.success)
      throw new RejectedError("invalid request", body.error.issues);
    return discovery().save(request.params.id, body.data);
  });

  const library = (): TopicLibrary => need(deps.library, "the database");
  app.get("/api/topic-library", async (request) =>
    library().list(parse(TopicLibraryQuery, request.query, "invalid request")),
  );
  app.get<{ Params: { id: string; topicId: string } }>(
    "/api/channels/:id/topics/:topicId",
    opts,
    async (request) => {
      const { id, topicId } = request.params;
      if (!Id.safeParse(topicId).success)
        throw new NotFoundError(`unknown topic ${topicId}`);
      return library().detail(
        id,
        topicId,
        parse(TopicDetailQuery, request.query, "invalid request"),
      );
    },
  );

  app.get<ById>("/api/channels/:id/topics", opts, async (request) =>
    trends().topics(request.params.id),
  );
  app.post<ById>(
    "/api/channels/:id/topics/scan",
    opts,
    async (request, reply) =>
      reply.code(202).send(await trends().scan(request.params.id)),
  );
  app.post<ById>("/api/scans/:id/cancel", opts, async (request) =>
    trends().cancel(request.params.id),
  );
  app.post<ById>("/api/topics/:id/dismiss", opts, async (request) =>
    trends().dismiss(request.params.id),
  );
  app.post<ById>("/api/topics/:id/restore", opts, async (request) =>
    trends().restore(request.params.id),
  );
  app.post<ById>("/api/topics/:id/video", opts, async (request, reply) => {
    const body = TopicVideo.safeParse(request.body);
    if (!body.success)
      throw new RejectedError("invalid request", body.error.issues);
    return reply
      .code(201)
      .send(
        await trends().makeVideo(
          request.params.id,
          need(deps.videos, "the database and the job queue"),
          body.data,
        ),
      );
  });
}
