import { EventData, StepKind, type Actor, type AgentId } from "@media/schema";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { topicHistory, trendTopic } from "../db/schema.js";
import type { Tx } from "../pipeline/steps.js";

// The durable history of a topic (V15-04, issue #441): for a future timeline,
// and for the selection events of V15-10 (#446).

export type TopicHistoryKind =
  | "discovered"
  | "scored"
  | "dismissed"
  | "restored"
  /** The owner chose it for a posting hour. */
  | "chosen"
  /** The owner said "not this one" to its video. */
  | "declined"
  | "video_created"
  | "video_start_moved"
  | "video_started"
  /** The owner approved a step of its video. */
  | "step_approved"
  | "video_done"
  | "video_rejected"
  /** A step of its video failed; a retry may still finish it. */
  | "step_failed"
  | "video_deleted"
  /** The owner said yes to its posts. */
  | "post_approved"
  /** The owner kept a post to do by hand, as its account went. */
  | "post_by_hand"
  | "post_asked"
  | "post_stuck"
  | "post_planned"
  | "post_moved"
  | "post_removed"
  | "post_stopped"
  | "post_published"
  | "post_failed"
  /** Of a posting hour (V15-10); the owner's own choice is `chosen`. */
  | "selection_provisional"
  | "selection_awaiting_approval"
  /** It was locked, and is only confirmed again. */
  | "selection_confirmed"
  | "selection_locked"
  /** Another topic took its hour; `code` says why. */
  | "selection_replaced"
  /** It lost its hour, and nothing took its place yet; `code` says why. */
  | "selection_released";

/** Details of an entry. As `EventData`, it has no free text (NFR-5). */
export const TopicHistoryData = EventData.extend({
  score: z.number().int().min(0).max(100).optional(),
  scoringVersion: z.number().int().min(1).optional(),
  rank: z.number().int().min(1).optional(),
  stepKind: StepKind.optional(),
  /** The posting hour it is about. */
  hour: z.iso.datetime().optional(),
  /** A reason as a fixed word, e.g. why a selection was replaced. */
  code: z
    .string()
    .regex(/^[a-z][a-z_]{0,39}$/)
    .optional(),
});
export type TopicHistoryData = z.infer<typeof TopicHistoryData>;

export interface NewTopicHistory {
  kind: TopicHistoryKind;
  actor: Actor;
  agent?: AgentId | null | undefined;
  videoId?: string | null | undefined;
  data?: TopicHistoryData | undefined;
}

/**
 * Adds an entry about a topic, in the transaction of the change it is about.
 * A topic that is gone gets none.
 */
export async function recordTopicHistory(
  tx: Tx | Db,
  topicId: string,
  entry: NewTopicHistory,
): Promise<void> {
  await insert(tx, eq(trendTopic.id, topicId), entry);
}

/** The same for the topic a video was made from; a video of no topic gets none. */
export async function recordVideoHistory(
  tx: Tx | Db,
  videoId: string,
  entry: Omit<NewTopicHistory, "videoId">,
): Promise<void> {
  await insert(tx, eq(trendTopic.videoId, videoId), { ...entry, videoId });
}

async function insert(
  tx: Tx | Db,
  which: ReturnType<typeof eq>,
  { kind, actor, agent, videoId, data }: NewTopicHistory,
): Promise<void> {
  const details = JSON.stringify(TopicHistoryData.parse(data ?? {}));
  await tx.execute(sql`
    insert into ${topicHistory}
      (channel_id, topic_id, video_id, kind, actor, agent, data)
    select ${trendTopic.channelId}, ${trendTopic.id},
      coalesce(${videoId ?? null}::uuid, ${trendTopic.videoId}),
      ${kind}, ${actor}, ${agent ?? null}, ${details}::jsonb
    from ${trendTopic}
    where ${which}`);
}

export interface TopicHistoryQuery {
  channelId: string;
  topicId?: string | undefined;
  /** Also finds the history of a video that is deleted. */
  videoId?: string | undefined;
  /** The `next` of the page before. */
  before?: number | undefined;
  limit?: number | undefined;
}

export interface TopicHistoryEntry {
  id: number;
  at: string;
  channelId: string;
  topicId: string;
  /** The topic's title, as it was found. */
  title: string;
  videoId: string | null;
  kind: TopicHistoryKind;
  actor: Actor;
  agent: AgentId | null;
  data: TopicHistoryData;
}

/** A channel's history, newest first. */
export async function topicTimeline(
  db: Tx | Db,
  { channelId, topicId, videoId, before, limit = 50 }: TopicHistoryQuery,
): Promise<{ entries: TopicHistoryEntry[]; next: number | null }> {
  const rows = await db
    .select({ h: topicHistory, title: trendTopic.title })
    .from(topicHistory)
    .innerJoin(trendTopic, eq(trendTopic.id, topicHistory.topicId))
    .where(
      and(
        eq(topicHistory.channelId, channelId),
        topicId ? eq(topicHistory.topicId, topicId) : undefined,
        videoId ? eq(topicHistory.videoId, videoId) : undefined,
        before
          ? sql`(${topicHistory.at}, ${topicHistory.id}) < (select at, id from ${topicHistory} where id = ${before})`
          : undefined,
      ),
    )
    .orderBy(desc(topicHistory.at), desc(topicHistory.id))
    .limit(limit + 1);
  const entries = rows.slice(0, limit).map(({ h, title }) => ({
    ...h,
    at: h.at.toISOString(),
    title,
  }));
  return { entries, next: rows.length > limit ? entries.at(-1)!.id : null };
}
