import { DEFAULT_DISCOVERY } from "@media/schema";
import { eq, sql, type SQL } from "drizzle-orm";
import { channelDiscovery, trendTopic } from "../db/schema.js";

// The two windows of a channel over its topics (V15-05), as conditions of a
// query on `trend_topic`. Nothing is written or deleted: an archived topic is
// only not shown, and longer windows bring it back. Deduplication of the daily
// search reads the rows themselves and must not use these.

/**
 * The stored column of the topic's channel, or the default without a row.
 * `${trendTopic}."…"` keeps the table's name also in a select list.
 */
function since(
  column:
    | typeof channelDiscovery.eligibleDays
    | typeof channelDiscovery.retentionDays,
  fallback: number,
  now: Date,
): SQL {
  return sql`(${trendTopic}."created_at" >= ${now.toISOString()}::timestamptz - make_interval(days => coalesce((select ${column} from ${channelDiscovery} where ${eq(channelDiscovery.channelId, sql`${trendTopic}."channel_id"`)}), ${fallback}::int)::int))`;
}

/**
 * The decisions `d` that hold a topic for a posting hour still ahead: chosen or
 * asked about, and not replaced since by another choice for that hour or by the
 * hour being filled or given up. The one rule of what "selected" is.
 */
export function holdingDecisions(now: Date): SQL {
  return sql`from autopilot_decision d
    where d.topic_id = ${trendTopic}."id"
      and d.channel_id = ${trendTopic}."channel_id"
      and d.kind in ('topic_chosen', 'topic_asked')
      and d.hour > ${now.toISOString()}::timestamptz
      and not exists (
        select 1 from autopilot_decision l
        where l.channel_id = d.channel_id and l.hour = d.hour and l.id > d.id
          and l.kind in ('topic_chosen', 'hour_filled', 'hour_empty', 'hour_missed', 'hour_opened')
      )`;
}

export const topicSelected = (now: Date): SQL =>
  sql`exists (select 1 ${holdingDecisions(now)})`;

/** Young enough for the Autopilot to choose it by itself. Says nothing of its status. */
export const topicFresh = (now: Date): SQL =>
  since(channelDiscovery.eligibleDays, DEFAULT_DISCOVERY.eligibleDays, now);

/** New, and fresh or already selected: what may still become a video by itself. */
export const topicEligible = (now: Date): SQL =>
  sql`(${trendTopic}."status" = 'new' and (${topicFresh(now)} or ${topicSelected(now)}))`;

/** Shown in lists: used ones forever, selected ones, others while they are kept. */
export const topicVisible = (now: Date): SQL =>
  sql`(${trendTopic}."status" = 'used' or ${since(channelDiscovery.retentionDays, DEFAULT_DISCOVERY.retentionDays, now)} or ${topicSelected(now)})`;
