import { inArray, sql, type SQL } from "drizzle-orm";
import {
  asset,
  avatarVersion,
  blindTest,
  channel,
  channelReference,
  libraryItem,
  step,
  styleRun,
  video,
  voiceSample,
  voiceTake,
  voiceVersion,
} from "../db/schema.js";
import type { Tx } from "../pipeline/steps.js";

/** The files of these videos that nothing else uses. */
export async function exclusiveFiles(tx: Tx, ids: string[]) {
  // Whoever is changing one of these files now ends first.
  await tx
    .select({ id: asset.id })
    .from(asset)
    .where(inArray(asset.videoId, ids))
    .for("update");
  return tx.delete(asset).where(onlyUsedBy(ids)).returning({
    objectKey: asset.objectKey,
    createdAt: asset.createdAt,
    kind: asset.kind,
    ttlClass: asset.ttlClass,
    bytes: asset.bytes,
    verifiedAt: asset.verifiedAt,
  });
}

/**
 * V12-92. Only assets owned by the selected videos are candidates. Look for
 * UUIDs even inside nested or stringified props, across channels and versions.
 * A false positive costs storage, a false negative loses somebody else's file.
 * Extract once in Postgres instead of loading every storyboard in the Studio.
 */
export function onlyUsedBy(ids: string[]): SQL {
  const shared = sql`
    select distinct lower(m[1]) from (
      select concat(input, output, draft) as body from ${step} where not ${inArray(step.videoId, ids)}
      union all select concat(topic, voice) from ${video} where not ${inArray(video.id, ids)}
      union all select concat(asset_id, meta) from ${libraryItem}
      union all select concat(brand_kit, avatar, voice) from ${channel}
      union all select avatar::text from ${avatarVersion}
      union all select config::text from ${voiceVersion}
      union all select entries::text from ${blindTest}
      union all select concat(config, output, audio_asset_id, speech_asset_id) from ${voiceTake}
      union all select asset_id::text from ${voiceSample}
      union all select asset_id::text from ${channelReference}
      union all select input::text from ${styleRun}
    ) refs, lateral regexp_matches(body, '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', 'gi') m
  `;
  return sql`${inArray(asset.videoId, ids)} and ${asset.id}::text not in (${shared})`;
}
