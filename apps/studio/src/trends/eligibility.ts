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

type Holding = "topic_chosen" | "topic_asked" | "topic_planned";

/**
 * `from` and `where` of the decisions `d` of these kinds that hold a topic for a
 * posting hour still ahead: not replaced since by another choice for that hour,
 * nor by the hour being filled, given up or released. An hour left empty holds
 * its topic again once the owner takes that back.
 */
export function holdingDecisions(
  now: Date,
  kinds: readonly Holding[] = ["topic_chosen", "topic_asked"],
): SQL {
  return sql`from autopilot_decision d
    where d.topic_id = ${trendTopic}."id"
      and d.channel_id = ${trendTopic}."channel_id"
      and d.kind in (${sql.raw(kinds.map((k) => `'${k}'`).join(", "))})
      and d.hour > ${now.toISOString()}::timestamptz
      and not exists (
        select 1 from autopilot_decision l
        where l.channel_id = d.channel_id and l.hour = d.hour and l.id > d.id
          and (
            l.kind in ('topic_chosen', 'topic_released', 'hour_filled', 'hour_missed')
            or (l.kind = 'hour_empty' and not exists (
              select 1 from autopilot_decision o
              where o.channel_id = l.channel_id and o.hour = l.hour and o.id > l.id
                and o.kind = 'hour_opened'
            ))
          )
      )`;
}

/**
 * Chosen by the owner, or asked about: what no expiry takes away. What the
 * Autopilot only plans does not count here, though the library shows it as
 * selected (`selection.ts`): it stays as eligible as its age makes it.
 */
export const topicSelected = (now: Date): SQL =>
  sql`exists (select 1 ${holdingDecisions(now)})`;

/** Young enough for the Autopilot to choose it by itself. Says nothing of its status. */
export const topicFresh = (now: Date): SQL =>
  since(channelDiscovery.eligibleDays, DEFAULT_DISCOVERY.eligibleDays, now);

/**
 * The owner took it out of the plan (`Planner.remove`) and did not choose it
 * since, for whatever hour. The planner reads this too, so both say the same.
 */
export const topicRemoved: SQL = sql`exists (
  select 1 from autopilot_decision r
  where r.topic_id = ${trendTopic}."id" and r.channel_id = ${trendTopic}."channel_id"
    and r.kind = 'topic_released' and r.details ->> 'why' = 'removed'
    and not exists (
      select 1 from autopilot_decision c
      where c.topic_id = r.topic_id and c.channel_id = r.channel_id
        and c.kind = 'topic_chosen' and c.id > r.id
    )
)`;

/** New, fresh or already selected, and not taken out by the owner: what may still become a video by itself. */
export const topicEligible = (now: Date): SQL =>
  sql`(${trendTopic}."status" = 'new' and (${topicFresh(now)} or ${topicSelected(now)}) and not ${topicRemoved})`;

/** Only the owner's removal keeps it from being eligible: they can still schedule it. */
export const topicOnlyRemoved = (now: Date): SQL =>
  sql`(${trendTopic}."status" = 'new' and ${topicFresh(now)} and ${topicRemoved})`;

/** Shown in lists: used ones forever, selected ones, others while they are kept. */
export const topicVisible = (now: Date): SQL =>
  sql`(${trendTopic}."status" = 'used' or ${since(channelDiscovery.retentionDays, DEFAULT_DISCOVERY.retentionDays, now)} or ${topicSelected(now)})`;
