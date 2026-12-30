import type { SelectionStatus, Selector } from "@media/schema";
import { sql, type SQL } from "drizzle-orm";
import { trendTopic } from "../db/schema.js";
import { holdingDecisions } from "./eligibility.js";

// How the library reads a topic's selection (V15-07), from the decisions of
// V15-10. `autopilot/selection.ts` reads the same rows hour by hour.

/**
 * Joined to a query on `trend_topic` as `held`: the decision of the next
 * posting hour that selects the topic, or nulls. Each hour has one selection:
 * the owner's choice while it holds, else the Autopilot's latest plan or
 * question. So a question the plan has moved on from selects nothing, though
 * its promise still keeps the topic from expiring (`topicSelected`).
 */
export const heldJoin = (now: Date): SQL => sql`left join lateral (
  select d.kind, d.hour, d.details
  ${holdingDecisions(now, ["topic_chosen", "topic_asked", "topic_planned"])}
    and (d.kind = 'topic_chosen' or not exists (
      select 1 from autopilot_decision p
      where p.channel_id = d.channel_id and p.hour = d.hour
        and (
          (p.id > d.id and (p.kind in ('topic_planned', 'topic_unplanned')
            or (p.kind = 'topic_asked' and p.topic_id is distinct from d.topic_id)))
          or (p.id < d.id and p.kind = 'topic_chosen' and not exists (
            select 1 from autopilot_decision e
            where e.channel_id = p.channel_id and e.hour = p.hour and e.id > p.id
              and e.kind in ('topic_released', 'hour_filled', 'hour_missed')
          ))
        )
    ))
  order by d.hour, d.id desc limit 1
) held on true`;

const is = <T extends string>(v: T) => sql.raw(`'${v}'`);

/** As it is stored: a lock is the owner's own act, not the channel's `lockConfirmed`. */
export const heldStatus: SQL = sql`case held.kind
  when 'topic_asked' then ${is<SelectionStatus>("awaiting_approval")}
  when 'topic_chosen' then coalesce(held.details ->> 'state', ${is<SelectionStatus>("confirmed")})
  when 'topic_planned' then held.details ->> 'state'
end`;

export const heldActor: SQL = sql`case held.kind
  when 'topic_chosen' then ${is<Selector>("owner")}
  when 'topic_asked' then ${is<Selector>("autopilot")}
  when 'topic_planned' then ${is<Selector>("autopilot")}
end`;

/** And neither took it back nor chose another one for that hour. */
const chosenByOwner: SQL = sql`exists (
  select 1 from autopilot_decision c
  where c.topic_id = ${trendTopic}."id" and c.kind = 'topic_chosen'
    and not exists (
      select 1 from autopilot_decision l
      where l.channel_id = c.channel_id and l.hour = c.hour and l.id > c.id
        and (l.kind = 'topic_released'
          or (l.kind = 'topic_chosen' and l.topic_id is distinct from c.topic_id))
    )
)`;

/**
 * Who picked a used topic: the Autopilot when it began the video and the owner
 * did not choose it; else the owner. Once the video is deleted, its history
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
