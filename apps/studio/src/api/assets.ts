import { AssetCreateRequest } from "@media/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { Db } from "../db/client.js";
import { channel } from "../db/schema.js";
import { BEING_DELETED } from "../channels/delete.js";
import { ConflictError, RejectedError } from "../errors.js";
import type { AssetService } from "../storage/assets.js";
import { need } from "./errors.js";
import { uuidParam } from "./worker.js";

/** A name the browser saves a download under (FR-PP-1): safe in a quoted header value. */
export const DOWNLOAD_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** Browser access to assets (TRD §4.2): playback and downloads, owner uploads (references, voice samples). */
export function registerAssetRoutes(
  app: FastifyInstance,
  deps: { assets: AssetService | undefined; db: Db | undefined },
): void {
  const assets = (): AssetService => need(deps.assets, "object storage");

  app.post("/api/assets", async (request) => {
    const body = AssetCreateRequest.safeParse(request.body);
    if (!body.success)
      throw new RejectedError("invalid asset", body.error.issues);
    if (body.data.jobId) throw new RejectedError("jobId is for worker uploads");
    let channelSlug: string | undefined;
    if (body.data.channelId) {
      const [c] = await need(deps.db, "the database")
        .select({ slug: channel.slug, deletingAt: channel.deletingAt })
        .from(channel)
        .where(eq(channel.id, body.data.channelId));
      if (!c) throw new RejectedError("unknown channelId");
      if (c.deletingAt) throw new ConflictError(BEING_DELETED);
      channelSlug = c.slug;
    }
    return assets().create(body.data, {
      channelId: body.data.channelId,
      channelSlug,
    });
  });

  app.get<{ Params: { id: string }; Querystring: { download?: string } }>(
    "/api/assets/:id/url",
    { preHandler: uuidParam },
    async (request) => {
      const { download } = request.query;
      if (download !== undefined && !DOWNLOAD_NAME.test(download))
        throw new RejectedError(
          "download must be a file name of letters, digits, '.', '_' or '-'",
        );
      return assets().downloadUrl(request.params.id, download);
    },
  );
}
