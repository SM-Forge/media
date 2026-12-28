import type { ChannelNumbers, VideoNumbers } from "@media/schema";
import type { FastifyInstance } from "fastify";
import type { Db } from "../db/client.js";
import { numbersOfChannel, numbersOfVideo } from "../posting/numbers-read.js";
import { need } from "./errors.js";
import { uuidParam } from "./worker.js";

/** What is stored of the posts and the accounts (FR-ST-1). It asks no platform. */
export function registerNumbersRoutes(
  app: FastifyInstance,
  db: Db | undefined,
): void {
  app.get<{ Params: { id: string } }>(
    "/api/videos/:id/numbers",
    { preHandler: uuidParam },
    (request): Promise<VideoNumbers> =>
      numbersOfVideo(need(db, "the database"), request.params.id),
  );
  app.get<{ Params: { id: string } }>(
    "/api/channels/:id/numbers",
    { preHandler: uuidParam },
    (request): Promise<ChannelNumbers> =>
      numbersOfChannel(need(db, "the database"), request.params.id),
  );
}
