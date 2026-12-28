import { eq, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { channelPosting, settings, video } from "../db/schema.js";
import type { Tx } from "../pipeline/steps.js";

// The one Stop (PRD FR-AP-3, ADR-M25). For everything it is `settings.stopped_at`,
// for one channel `channel_posting.stopped_at`; both also stop posting, and the
// database refuses one without the other. What was started before a Stop is
// held: the worker is given none of its jobs (`jobs/lanes.ts`), and no start or
// search of the Studio's own begins. What the owner starts by hand after it runs.
//
// Whoever begins something calls `readStops` first, in the same transaction: a
// Stop changes `settings` too, also that of one channel, so it waits for this
// transaction, or is seen by it. In the order of locks it comes after
// `channel_posting` and posts, and before the rows of the Autopilot.

export interface Stops {
  /** Since when everything is stopped. */
  all: Date | null;
  /** Since when this channel is. */
  channel: Date | null;
}

/** Until the transaction ends, no Stop begins or ends. */
export async function holdStops(tx: Tx): Promise<Date | null> {
  const read = () =>
    tx.select({ at: settings.stoppedAt }).from(settings).for("share");
  let [row] = await read();
  if (!row) {
    await tx.insert(settings).values({ id: 1 }).onConflictDoNothing();
    [row] = await read();
  }
  return row!.at;
}

export async function readStops(tx: Tx, channelId: string): Promise<Stops> {
  const all = await holdStops(tx);
  // After the lock: a Stop of the channel that it waited for is seen now.
  const [row] = await tx
    .select({ at: channelPosting.stoppedAt })
    .from(channelPosting)
    .where(eq(channelPosting.channelId, channelId));
  return { all, channel: row?.at ?? null };
}

/** For a query that joins `settings` and the `channel_posting` of the channel: begun before a Stop that still holds. */
export const isHeld = (since: PgColumn | SQL): SQL<boolean> =>
  sql<boolean>`coalesce(${since} < greatest(${settings.stoppedAt}, ${channelPosting.stoppedAt}), false)`;

/** Since when a video counts as begun: the owner's last start of it by hand. */
export const VIDEO_BEGUN = sql`coalesce(${video.byHandAt}, ${video.createdAt})`;

/** The database's clock, as it is at this moment and not when the transaction began. */
export const THIS_MOMENT = sql`clock_timestamp()`;

/** The video is locked, and is one that a Stop holds. */
export async function lockIfHeld(tx: Tx, videoId: string): Promise<boolean> {
  await tx
    .select({ id: video.id })
    .from(video)
    .where(eq(video.id, videoId))
    .for("update");
  await holdStops(tx);
  const [row] = await tx
    .select({ held: isHeld(VIDEO_BEGUN) })
    .from(video)
    .leftJoin(channelPosting, eq(channelPosting.channelId, video.channelId))
    .leftJoin(settings, eq(settings.id, 1))
    .where(eq(video.id, videoId));
  return row?.held ?? false;
}

/** When the owner asked for it: the beginning of this transaction, however long it waits for a lock. A Stop pressed since is later. */
export const ASKED_NOW = sql`now()`;

/**
 * The owner starts something of this video by hand, so a Stop from before no
 * longer holds it. In the transaction that starts it: on its own it could undo
 * a Stop pressed in between. Only for what the owner does: whatever the Studio
 * does by itself (a repair, an answer to a check) must never call it.
 */
export async function byHand(tx: Tx, videoId: string): Promise<void> {
  await tx
    .update(video)
    .set({ byHandAt: ASKED_NOW })
    .where(eq(video.id, videoId));
}
