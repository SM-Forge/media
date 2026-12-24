import type { VoiceConfig } from "@media/schema";
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { asset } from "../db/schema.js";
import { RejectedError } from "../errors.js";
import type { AssetService } from "../storage/assets.js";

/** The samples of a cloned voice must be uploaded `voice_sample` assets. */
export async function requireSamples(
  db: Db,
  assets: AssetService | undefined,
  voice: VoiceConfig,
): Promise<void> {
  if (voice.source === "library") return;
  const ids = [...new Set(voice.sampleAssetIds)];
  const rows = await db
    .select({ id: asset.id })
    .from(asset)
    .where(and(inArray(asset.id, ids), eq(asset.kind, "voice_sample")));
  if (rows.length !== ids.length)
    throw new RejectedError(
      "sampleAssetIds must be uploaded voice_sample assets",
    );
  await requireAssets(assets).verify(ids);
}

export function requireAssets(assets: AssetService | undefined): AssetService {
  if (!assets)
    throw Object.assign(new Error("object storage is not configured"), {
      statusCode: 503,
    });
  return assets;
}
