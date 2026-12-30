import type { SelectionStatus, Selector } from "@media/schema";
import { sql, type SQL } from "drizzle-orm";
import { channelDiscovery, trendTopic } from "../db/schema.js";
import { holdingDecisions } from "./eligibility.js";

// How the library reads a topic's selection (V15-07), from the decisions there
// are. This file and `holdingDecisions` are what V15-10 (#446) changes when it
// stores selections of its own.

/**
 * Joined to a query on `trend_topic` as `held`: the decision of the next
 * posting hour that holds the topic, or nulls.
 */
export const heldJoin = (now: Date): SQL => sql`left join lateral (
  select d.kind, d.hour ${holdingDecisions(now)}
  order by d.hour, d.id desc limit 1
) held on true`;

const is = <T extends string>(v: T) => sql.raw(`'${v}'`);

/**
 * Asked about: it waits for the owner. Chosen by the owner: locked where the
 * channel locks what is confirmed. Nothing stores a provisional one yet.
 */
export const heldStatus: SQL = sql`case held.kind
  when 'topic_asked' then ${is<SelectionStatus>("awaiting_approval")}
  when 'topic_chosen' then case when coalesce((
      select ${channelDiscovery.lockConfirmed} from ${channelDiscovery}
      where ${channelDiscovery.channelId} = ${trendTopic}."channel_id"
    ), true) then ${is<SelectionStatus>("locked")} else ${is<SelectionStatus>("confirmed")} end
end`;

export const heldActor: SQL = sql`case held.kind
  when 'topic_asked' then ${is<Selector>("autopilot")}
  when 'topic_chosen' then ${is<Selector>("owner")}
end`;

const chosenByOwner: SQL = sql`exists (
  select 1 from autopilot_decision c
  where c.topic_id = ${trendTopic}."id" and c.kind = 'topic_chosen'
)`;

/**
 * Who picked a used topic: the Autopilot when it began the video and the owner
 * never chose the topic; else the owner. Once the video is deleted, its history
 * says who made it (`system` is the Autopilot); null when it says nothing, or
 * two videos say different things.
 */
export const usedActor: SQL = sql`case
  when ${trendTopic}."video_id" is null then (
    select case
      when bool_and(h.actor = 'owner') then ${is<Selector>("owner")}
      when bool_and(h.actor = 'system') then
        case when ${chosenByOwner} then ${is<Selector>("owner")} else ${is<Selector>("autopilot")} end
    end
    from topic_history h
    where h.topic_id = ${trendTopic}."id" and h.kind = 'video_created'
  )
  when exists (select 1 from autopilot_start a where a.video_id = ${trendTopic}."video_id")
    and not ${chosenByOwner} then ${is<Selector>("autopilot")}
  else ${is<Selector>("owner")}
end`;
