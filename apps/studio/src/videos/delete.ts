import { inArray, notInArray, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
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
    keptForPost: asset.keptForPost,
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
export const onlyUsedBy = (ids: string[]): SQL =>
  sql`${inArray(asset.videoId, ids)} and ${notUsedOutside({ videoIds: ids })}`;

/** What is being deleted: what it mentions itself does not keep a file. */
export interface Going {
  videoIds?: string[];
  /** A whole channel (V12-93), its videos included. */
  channelId?: string;
  /** Saved voices that go with it. */
  voiceIds?: string[];
}

/** No row outside `going` mentions the asset: the one test of what is shared. */
export function notUsedOutside(going: Going): SQL {
  const { videoIds = [], channelId = null, voiceIds = [] } = going;
  const stays = (column: PgColumn) =>
    channelId ? sql`${column} is distinct from ${channelId}` : sql`true`;
  const videoStays = (column: PgColumn) =>
    channelId
      ? sql`${column} not in (select ${video.id} from ${video} where ${video.channelId} = ${channelId})`
      : notInArray(column, videoIds);
  const versions = sql`(select ${voiceVersion.id}::text from ${voiceVersion} where ${inArray(voiceVersion.voiceId, voiceIds)})`;
  const shared = sql`
    select distinct lower(m[1]) from (
      select concat(input, output, draft) as body from ${step} where ${videoStays(step.videoId)}
      union all select concat(topic, voice) from ${video} where ${videoStays(video.id)}
      union all select concat(asset_id, meta) from ${libraryItem} where ${stays(libraryItem.channelId)}
      union all select concat(brand_kit, avatar, voice) from ${channel} where ${stays(channel.id)}
      union all select avatar::text from ${avatarVersion} where ${stays(avatarVersion.channelId)}
      union all select config::text from ${voiceVersion} where ${notInArray(voiceVersion.voiceId, voiceIds)}
      union all select e::text from ${blindTest}, jsonb_array_elements(entries) e
        where coalesce(e ->> 'versionId', '') not in ${versions}
      union all select concat(
        -- The takes of a voice that goes need its recordings only until they are made.
        case when ${inArray(voiceTake.voiceId, voiceIds)} and status in ('done', 'failed') then null else config end,
        output, audio_asset_id, speech_asset_id) from ${voiceTake}
      -- What the Voice Lab notes about a recording is no use of it by somebody else.
      union all select asset_id::text from ${voiceSample} where ${channelId === null}
      union all select asset_id::text from ${channelReference} where ${stays(channelReference.channelId)}
      union all select input::text from ${styleRun} where ${stays(styleRun.channelId)}
    ) refs, lateral regexp_matches(body, '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', 'gi') m
  `;
  return sql`${asset.id}::text not in (${shared})`;
}
