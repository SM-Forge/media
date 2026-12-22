import { AssetCreateRequest } from "@media/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { Db } from "../db/client.js";
import { channel } from "../db/schema.js";
import { RejectedError } from "../errors.js";
import type { AssetService } from "../storage/assets.js";
import { need } from "./errors.js";
import { uuidParam } from "./worker.js";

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
        .select({ slug: channel.slug })
        .from(channel)
        .where(eq(channel.id, body.data.channelId));
      if (!c) throw new RejectedError("unknown channelId");
      channelSlug = c.slug;
    }
    return assets().create(body.data, {
      channelId: body.data.channelId,
      channelSlug,
    });
  });

  app.get<{ Params: { id: string } }>(
    "/api/assets/:id/url",
    { preHandler: uuidParam },
    async (request) => assets().downloadUrl(request.params.id),
  );
}
