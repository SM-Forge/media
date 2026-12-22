import type { Readable } from "node:stream";
import { ChannelInput } from "@media/schema";
import type { FastifyInstance } from "fastify";
import type { ChannelService } from "../channels/service.js";
import { RejectedError } from "../errors.js";
import { need } from "./errors.js";
import { uuidParam } from "./worker.js";

/** Content types the import route takes as a raw stream (the archive is gzip). */
export const ARCHIVE_TYPES = ["application/gzip", "application/x-gzip"];

function channelInput(body: unknown): ChannelInput {
  const parsed = ChannelInput.safeParse(body);
  if (!parsed.success)
    throw new RejectedError("invalid channel", parsed.error.issues);
  return parsed.data;
}

/** Channels: CRUD, archive, export and import (PRD FR-CH-1, FR-CH-2). The list is in catalog.ts. */
export function registerChannelRoutes(
  app: FastifyInstance,
  deps: { channels: ChannelService | undefined },
): void {
  const channels = (): ChannelService => need(deps.channels, "the database");
  type ById = { Params: { id: string } };
  const opts = { preHandler: uuidParam };

  // Hand the archive over as a stream: it can hold voice samples and music.
  app.addContentTypeParser(ARCHIVE_TYPES, (_request, payload, done) =>
    done(null, payload),
  );

  app.post("/api/channels", async (request, reply) =>
    reply.code(201).send(await channels().create(channelInput(request.body))),
  );
  app.get<ById>("/api/channels/:id", opts, async (request) =>
    channels().get(request.params.id),
  );
  app.put<ById>("/api/channels/:id", opts, async (request) =>
    channels().update(request.params.id, channelInput(request.body)),
  );
  app.post<ById>("/api/channels/:id/archive", opts, async (request) =>
    channels().setArchived(request.params.id, true),
  );
  app.post<ById>("/api/channels/:id/restore", opts, async (request) =>
    channels().setArchived(request.params.id, false),
  );
  app.delete<ById>("/api/channels/:id", opts, async (request, reply) => {
    await channels().remove(request.params.id);
    return reply.code(204).send();
  });

  app.get<ById>("/api/channels/:id/export", opts, async (request, reply) => {
    const { filename, stream } = await channels().export(
      request.params.id,
      (error) => request.log.error({ err: error }, "channel export failed"),
    );
    return reply
      .header("content-type", "application/gzip")
      .header("content-disposition", `attachment; filename="${filename}"`)
      .header("cache-control", "no-store")
      .send(stream);
  });

  app.post("/api/channels/import", async (request, reply) => {
    if (!ARCHIVE_TYPES.includes(request.headers["content-type"] ?? ""))
      throw new RejectedError(
        "send the archive as application/gzip (a .media-channel.tar.gz file)",
      );
    return reply
      .code(201)
      .send(await channels().import(request.body as Readable));
  });
}
