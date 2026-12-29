import type { Readable } from "node:stream";
import {
  AvatarApproval,
  ChannelAvatar,
  ChannelDelete,
  ChannelSave,
  ChannelUpdate,
  PlatformStopsQuery,
} from "@media/schema";
import type { FastifyInstance } from "fastify";
import type { AvatarService } from "../channels/avatars.js";
import type { ChannelDeletion } from "../channels/delete.js";
import type { ChannelService } from "../channels/service.js";
import { RejectedError } from "../errors.js";
import type { Sending } from "../posting/sending.js";
import { need, parse } from "./errors.js";
import { uuidParam } from "./worker.js";

/** Content types the import route takes as a raw stream (the archive is gzip). */
export const ARCHIVE_TYPES = ["application/gzip", "application/x-gzip"];

function channelSave(body: unknown): ChannelSave {
  const parsed = ChannelSave.safeParse(body);
  if (!parsed.success)
    throw new RejectedError("invalid channel", parsed.error.issues);
  return parsed.data;
}

/** Channels: CRUD, archive, export and import (PRD FR-CH-1, FR-CH-2). The list is in catalog.ts. */
export function registerChannelRoutes(
  app: FastifyInstance,
  deps: {
    channels: ChannelService | undefined;
    sending?: Sending | undefined;
    deletion: ChannelDeletion | undefined;
    avatars: AvatarService | undefined;
  },
): void {
  const channels = (): ChannelService => need(deps.channels, "the database");
  type ById = { Params: { id: string } };
  const opts = { preHandler: uuidParam };

  // Hand the archive over as a stream: it can hold voice samples and music.
  app.addContentTypeParser(ARCHIVE_TYPES, (_request, payload, done) =>
    done(null, payload),
  );

  app.post("/api/channels", async (request, reply) =>
    reply.code(201).send(await channels().create(channelSave(request.body))),
  );
  app.get<ById>("/api/channels/:id", opts, async (request) =>
    channels().get(request.params.id),
  );
  app.put<ById>("/api/channels/:id", opts, async (request) =>
    channels().update(
      request.params.id,
      parse(ChannelUpdate, request.body, "invalid channel"),
    ),
  );
  // Asked before a save: what taking a platform off would stop (FR-PO-12).
  app.get<ById>("/api/channels/:id/stops", opts, async (request) =>
    channels().stops(
      request.params.id,
      parse(PlatformStopsQuery, request.query, "invalid platforms").off,
    ),
  );
  app.post<ById>("/api/channels/:id/archive", opts, async (request) => {
    const archived = await channels().setArchived(request.params.id, true);
    // It posts nothing more: what a platform has already comes back.
    await deps.sending?.settle({ channelId: request.params.id });
    return archived;
  });
  app.post<ById>("/api/channels/:id/restore", opts, async (request) =>
    channels().setArchived(request.params.id, false),
  );
  // Not a DELETE: what the owner typed and chose goes with it (V12-93).
  const deletion = (): ChannelDeletion => need(deps.deletion, "the database");
  app.get<ById>("/api/channels/:id/deletion", opts, async (request) =>
    deletion().plan(request.params.id),
  );
  app.post<ById>("/api/channels/:id/deletion", opts, async (request, reply) => {
    await deletion().remove(
      request.params.id,
      parse(ChannelDelete, request.body, "invalid deletion"),
    );
    return reply.code(204).send();
  });

  // The avatar designer (FR-AV-3): versions, and the one new videos show.
  const avatars = (): AvatarService => need(deps.avatars, "the database");
  app.get("/api/avatars", async () => avatars().list());
  app.post<ById>("/api/channels/:id/avatars", opts, async (request, reply) =>
    reply
      .code(201)
      .send(
        await avatars().save(
          request.params.id,
          parse(ChannelAvatar, request.body, "invalid avatar"),
        ),
      ),
  );
  app.put<ById>("/api/channels/:id/avatar", opts, async (request) =>
    avatars().approve(
      request.params.id,
      parse(AvatarApproval, request.body, "invalid version").version,
    ),
  );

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
