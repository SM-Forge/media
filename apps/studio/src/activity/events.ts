import {
  besideOf,
  EventData,
  NOTIFICATION_TYPES,
  type Actor,
  type AgentId,
  type EventPage,
  type EventQuery,
  type EventType,
  type Notifications,
  type NotificationsCleared,
  type NotificationsRead,
  type StepKind,
  type StudioEvent,
} from "@media/schema";
import {
  and,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  notExists,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { Db } from "../db/client.js";
import {
  BACKUP_EVENT_TYPES,
  channel,
  event,
  post,
  step,
  video,
} from "../db/schema.js";
import type { Tx } from "../pipeline/steps.js";
import {
  recordTopicHistory,
  recordVideoHistory,
  type TopicHistoryKind,
} from "../trends/history.js";

export interface NewEvent {
  type: EventType;
  actor: Actor;
  agent?: AgentId | null | undefined;
  /** For an event of no video; a video's event takes the video's channel. */
  channelId?: string | undefined;
  videoId?: string | undefined;
  /** The topic it is about: for its history only, not stored on the event. */
  topicId?: string | undefined;
  /** No version: the step has not started. */
  step?: { kind: StepKind; version?: number } | undefined;
  data?: EventData | undefined;
}

/** Records an event, in the transaction of the change it is about. */
export async function recordEvent(tx: Tx | Db, e: NewEvent): Promise<void> {
  const beside = await alsoWaits(tx, e);
  await tx.insert(event).values({
    type: e.type,
    actor: e.actor,
    agent: e.agent ?? null,
    channelId: e.videoId
      ? sql`(SELECT ${video.channelId} FROM ${video} WHERE ${video.id} = ${e.videoId})`
      : (e.channelId ?? null),
    videoId: e.videoId ?? null,
    stepKind: e.step?.kind ?? null,
    stepVersion: e.step?.version ?? null,
    data: EventData.parse({ ...e.data, ...(beside && { beside }) }),
  });
  await alsoInHistory(tx, e);
}

/** The events that are part of a topic's history too, and what they are called there. */
const IN_HISTORY: Partial<Record<EventType, TopicHistoryKind>> = {
  topic_dismissed: "dismissed",
  topic_restored: "restored",
  video_created: "video_created",
  video_start_moved: "video_start_moved",
  video_started: "video_started",
  step_approved: "step_approved",
  video_done: "video_done",
  video_rejected: "video_rejected",
  step_failed: "step_failed",
  post_planned: "post_planned",
  post_moved: "post_moved",
  post_removed: "post_removed",
  post_stopped: "post_stopped",
  post_published: "post_published",
  post_failed: "post_failed",
  post_asked: "post_asked",
  post_stuck: "post_stuck",
};

async function alsoInHistory(tx: Tx | Db, e: NewEvent): Promise<void> {
  const kind = IN_HISTORY[e.type];
  if (!kind) return;
  const data = { ...e.data, ...(e.step && { stepKind: e.step.kind }) };
  const entry = { kind, actor: e.actor, agent: e.agent, data };
  if (e.topicId) await recordTopicHistory(tx, e.topicId, entry);
  else if (e.videoId) await recordVideoHistory(tx, e.videoId, entry);
}

/**
 * A gate that opens while the one beside it still waits: the video has one
 * notification, the new one, which speaks for both.
 */
async function alsoWaits(
  tx: Tx | Db,
  { type, videoId, step: of }: NewEvent,
): Promise<StepKind | undefined> {
  const beside = of && besideOf(of.kind);
  if (type !== "gate_opened" || !videoId || !beside) return;
  const [other] = await tx
    .select({ status: step.status })
    .from(step)
    .where(and(eq(step.videoId, videoId), eq(step.kind, beside)))
    .orderBy(desc(step.version))
    .limit(1);
  if (other?.status !== "waiting_owner") return;
  await tx
    .update(event)
    .set({ readAt: sql`now()` })
    .where(
      and(
        eq(event.videoId, videoId),
        eq(event.stepKind, beside),
        eq(event.type, "gate_opened"),
        isNull(event.readAt),
      ),
    );
  return beside;
}

/** The owner acted on a step, or on the whole video: what it asked for is no longer news. */
export async function settleNotifications(
  tx: Tx,
  videoId: string,
  kind?: StepKind,
): Promise<void> {
  await tx
    .update(event)
    .set({ readAt: sql`now()` })
    .where(
      and(
        eq(event.videoId, videoId),
        kind ? eq(event.stepKind, kind) : isNotNull(event.stepKind),
        isNotification,
        isNull(event.readAt),
      ),
    );
}

/** The owner acted on the STYLE.md of a channel: the news about it is old. */
export async function settleStyleNews(
  tx: Tx,
  channelId: string,
): Promise<void> {
  await tx
    .update(event)
    .set({ readAt: sql`now()` })
    .where(
      and(
        eq(event.channelId, channelId),
        inArray(event.type, ["style_ready", "style_failed"]),
        isNull(event.readAt),
      ),
    );
}

/** Nothing of the video is left to post now: the news that it was due is old. */
export async function settlePostNews(tx: Tx, videoId: string): Promise<void> {
  const due = tx
    .select()
    .from(post)
    .where(
      and(
        eq(post.videoId, videoId),
        eq(post.state, "hand"),
        isNull(post.postedAt),
        lte(post.plannedAt, sql`now()`),
      ),
    );
  await tx
    .update(event)
    .set({ readAt: sql`now()` })
    .where(
      and(
        eq(event.videoId, videoId),
        eq(event.type, "post_due"),
        isNull(event.readAt),
        notExists(due),
      ),
    );
}

/**
 * News only when the Studio did it: a post it put online, not one the owner
 * ticked; one it stopped, as its platform is not on the channel's list (FR-PO-12);
 * and that Autopilot took the place of a switch (ADR-M30).
 */
const NEWS_OF_THE_STUDIO: EventType[] = [
  "post_published",
  "post_stopped",
  "global_auto_changed",
];
const isNotification = or(
  inArray(event.type, [...NOTIFICATION_TYPES]),
  and(inArray(event.type, NEWS_OF_THE_STUDIO), eq(event.actor, "system")),
)!;
const notified = (e: Pick<typeof event.$inferSelect, "type" | "actor">) =>
  (NOTIFICATION_TYPES as readonly string[]).includes(e.type) ||
  ((NEWS_OF_THE_STUDIO as string[]).includes(e.type) && e.actor === "system");
const inCentre = and(isNotification, isNull(event.clearedAt));
/** The latest notifications the centre lists. */
const NOTIFICATION_LIMIT = 50;

const select = (db: Db) =>
  db
    .select({
      e: event,
      channelName: channel.name,
      videoTitle: video.title,
    })
    .from(event)
    .leftJoin(channel, eq(channel.id, event.channelId))
    .leftJoin(video, eq(video.id, event.videoId))
    .orderBy(desc(event.id));

const toEvent = ({
  e,
  channelName,
  videoTitle,
}: Awaited<ReturnType<typeof select>>[number]): StudioEvent => ({
  id: e.id,
  at: e.at.toISOString(),
  // Both callers filter out internal backup state before mapping the rows.
  type: e.type as EventType,
  actor: e.actor,
  agent: e.agent,
  channelId: e.channelId,
  channelName,
  videoId: e.videoId,
  videoTitle,
  stepKind: e.stepKind,
  stepVersion: e.stepVersion,
  data: e.data,
  read: !notified(e) || e.readAt !== null,
});

export async function listEvents(db: Db, q: EventQuery): Promise<EventPage> {
  const rows = await select(db)
    .where(
      and(
        notInArray(event.type, [...BACKUP_EVENT_TYPES]),
        q.channelId ? eq(event.channelId, q.channelId) : undefined,
        q.videoId ? eq(event.videoId, q.videoId) : undefined,
        q.before ? lt(event.id, q.before) : undefined,
      ),
    )
    .limit(q.limit + 1);
  const events = rows.slice(0, q.limit).map(toEvent);
  return {
    events,
    next: rows.length > q.limit ? events.at(-1)!.id : null,
  };
}

export async function notifications(db: Db): Promise<Notifications> {
  const [unread] = await db
    .select({ n: count() })
    .from(event)
    .where(and(inCentre, isNull(event.readAt)));
  const rows = await select(db).where(inCentre).limit(NOTIFICATION_LIMIT);
  return { unread: unread!.n, events: rows.map(toEvent) };
}

export async function markRead(db: Db, which: NotificationsRead) {
  await db
    .update(event)
    .set({ readAt: sql`now()` })
    .where(
      and(
        isNotification,
        isNull(event.readAt),
        "id" in which ? eq(event.id, which.id) : lte(event.id, which.upTo),
      ),
    );
}

/** What was unread stays so underneath: an undo brings it back as it was. */
export async function clearNotifications(
  db: Db,
  upTo: number,
): Promise<NotificationsCleared> {
  const clearedAt = new Date();
  await db
    .update(event)
    .set({ clearedAt })
    .where(and(inCentre, lte(event.id, upTo)));
  return {
    ...(await notifications(db)),
    clearedAt: clearedAt.toISOString(),
  };
}

export async function restoreNotifications(db: Db, clearedAt: string) {
  await db
    .update(event)
    .set({ clearedAt: null })
    .where(eq(event.clearedAt, new Date(clearedAt)));
}
