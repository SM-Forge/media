import { DEFAULT_DISCOVERY, type SelectionState } from "@media/schema";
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

/** Selected for a posting hour still ahead by the decision `d`, and by none since otherwise. */
const holding = (now: Date): SQL => sql`
  d.topic_id = ${trendTopic}."id"
  and d.channel_id = ${trendTopic}."channel_id"
  and d.hour > ${now.toISOString()}::timestamptz
  and not exists (
    select 1 from autopilot_decision l
    where l.channel_id = d.channel_id and l.hour = d.hour and l.id > d.id
      and (
        l.kind in ('topic_chosen', 'topic_released', 'hour_filled', 'hour_missed')
        or (d.kind = 'topic_planned' and l.kind in ('topic_planned', 'topic_unplanned'))
        -- Left empty, unless the owner took that back: then the choice holds again.
        or (l.kind = 'hour_empty' and not exists (
          select 1 from autopilot_decision o
          where o.channel_id = l.channel_id and o.hour = l.hour and o.id > l.id
            and o.kind = 'hour_opened'
        ))
      )
  )`;

/**
 * Chosen or asked about for a posting hour still ahead, and not replaced since
 * by another choice for that hour or by the hour being filled or given up.
 * What the Autopilot only plans (`provisional`) does not count: it expires.
 */
export const topicSelected = (now: Date): SQL => sql`exists (
    select 1 from autopilot_decision d
    where d.kind in ('topic_chosen', 'topic_asked') and ${holding(now)}
  )`;

/**
 * How a topic is selected for an hour ahead (V15-10): a `SelectionState`, or
 * null. The owner's choice first. Says nothing of the topic's own status: one
 * that is used or dismissed is that first. `selectionsIn` has the hours.
 */
export const topicSelectionState = (
  now: Date,
): SQL<SelectionState | null> => sql<SelectionState | null>`(
    select case d.kind
      when 'topic_chosen' then coalesce(d.details->>'state', 'confirmed')
      when 'topic_asked' then 'awaiting_approval'
      else d.details->>'state' end
    from autopilot_decision d
    where d.kind in ('topic_chosen', 'topic_asked', 'topic_planned')
      and ${holding(now)}
    order by (d.kind = 'topic_chosen') desc, d.id desc
    limit 1
  )`;

/** Young enough for the Autopilot to choose it by itself. Says nothing of its status. */
export const topicFresh = (now: Date): SQL =>
  since(channelDiscovery.eligibleDays, DEFAULT_DISCOVERY.eligibleDays, now);

/** New, and fresh or already selected: what may still become a video by itself. */
export const topicEligible = (now: Date): SQL =>
  sql`(${trendTopic}."status" = 'new' and (${topicFresh(now)} or ${topicSelected(now)}))`;

/** Shown in lists: used ones forever, selected ones, others while they are kept. */
export const topicVisible = (now: Date): SQL =>
  sql`(${trendTopic}."status" = 'used' or ${since(channelDiscovery.retentionDays, DEFAULT_DISCOVERY.retentionDays, now)} or ${topicSelected(now)})`;
