import type { Platform, PlatformStops, StoppedPost } from "@media/schema";
import { and, asc, count, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { recordEvent, settlePostNews } from "../activity/events.js";
import { forgetYes } from "../autopilot/one-yes.js";
import { begunBy } from "../autopilot/standing.js";
import type { Db } from "../db/client.js";
import { channel, post, video } from "../db/schema.js";
import { ConflictError } from "../errors.js";
import type { Tx } from "../pipeline/steps.js";
import {
  isExposed,
  isUnsure,
  leftOf,
  lockHours,
  storyLine,
} from "./planning.js";

// The channel's list of platforms decides where it posts (PRD FR-PO-12,
// ADR-M20). An account elsewhere gets nothing. Whoever takes a platform off
// stops its open posts in the same transaction, under the row of
// `channel_posting`: whoever plans, says yes or sends holds that row while it
// reads the list, so each of them is before the change, or sees it.
//
// The locks are those of ADR-M24, with the channel's own row first, as when an
// account is disconnected: channel, videos by id, hours, posts.

/** Not decided yet: with the Studio, with the owner, or on its way. */
const OPEN = ["hand", "planned", "handed", "sending", "ask"] as const;

const openOn = (channelId: string, platforms: readonly Platform[]) =>
  and(
    eq(video.channelId, channelId),
    inArray(post.platform, [...platforms]),
    inArray(post.state, [...OPEN]),
    isNull(post.postedAt),
  );

/** Under the lock of the channel's hours. */
export async function offTheList(
  tx: Tx,
  channelId: string,
  platform: Platform,
): Promise<boolean> {
  const [c] = await tx
    .select({ platforms: channel.platforms })
    .from(channel)
    .where(eq(channel.id, channelId));
  return !c?.platforms.includes(platform);
}

/** How many open posts there are on each of these. */
export async function stopsOf(
  db: Db,
  channelId: string,
  platforms: readonly Platform[],
): Promise<PlatformStops> {
  if (platforms.length === 0) return [];
  return db
    .select({ platform: post.platform, posts: count() })
    .from(post)
    .innerJoin(video, eq(video.id, post.videoId))
    .where(openOn(channelId, platforms))
    .groupBy(post.platform)
    .orderBy(asc(post.platform));
}

/**
 * Stops these posts of one video, as the owner's own Stop does: its yes is over,
 * what a platform has is taken back by whoever sends, and a call that is being
 * made is not cut. One planned by hand is nowhere yet, so it leaves the calendar.
 */
export async function takeOut(
  tx: Tx,
  videoId: string,
  platforms: readonly Platform[],
): Promise<void> {
  await tx
    .update(post)
    .set({
      state: "stopped",
      approvedAt: null,
      retryAt: null,
      story: sql`${post.story} || ${JSON.stringify([storyLine("off_list")])}::jsonb`,
    })
    .where(
      and(eq(post.videoId, videoId), inArray(post.platform, [...platforms])),
    );
  const its = await begunBy(tx, videoId);
  if (its) await forgetYes(tx, its, platforms);
}

export type Taken = Pick<StoppedPost, "videoId" | "title" | "platform">;

/** Someone planned one more between the look for the videos and the lock of the hours. */
class Meanwhile extends Error {}

/** Before the list changes, in its transaction, which holds the channel's row. */
export async function stopPosts(
  tx: Tx,
  channelId: string,
  platforms: readonly Platform[],
): Promise<Taken[]> {
  const which = openOn(channelId, platforms);
  const locked = await tx
    .select({ id: video.id })
    .from(video)
    .where(
      inArray(
        video.id,
        tx
          .select({ id: post.videoId })
          .from(post)
          .innerJoin(video, eq(video.id, post.videoId))
          .where(which),
      ),
    )
    .orderBy(asc(video.id))
    .for("update");
  await lockHours(tx, channelId);
  const rows = await tx
    .select({
      videoId: post.videoId,
      title: video.title,
      platform: post.platform,
      state: post.state,
    })
    .from(post)
    .innerJoin(video, eq(video.id, post.videoId))
    .where(which)
    .orderBy(asc(post.plannedAt), asc(post.videoId), asc(post.platform))
    .for("update", { of: post });
  const ids = [...new Set(rows.map((r) => r.videoId))];
  // Its video cannot be locked now: whoever holds it may wait for these hours.
  if (ids.some((id) => !locked.some((v) => v.id === id))) throw new Meanwhile();
  for (const videoId of ids) {
    const its = rows.filter((r) => r.videoId === videoId);
    const hand = its.filter((r) => r.state === "hand").map((r) => r.platform);
    const sent = its.filter((r) => r.state !== "hand").map((r) => r.platform);
    await takeOut(tx, videoId, [...sent, ...hand]);
    if (hand.length > 0)
      await tx
        .delete(post)
        .where(and(eq(post.videoId, videoId), inArray(post.platform, hand)));
    await recordEvent(tx, {
      type: "post_stopped",
      actor: "owner",
      videoId,
      data: { platforms: its.map((r) => r.platform) },
    });
    await settlePostNews(tx, videoId);
  }
  return rows.map(({ videoId, title, platform }) => ({
    videoId,
    title,
    platform,
  }));
}

/** Again from the start when a post came in between; each time, what came is locked first. */
export async function unlessMeanwhile<T>(change: () => Promise<T>): Promise<T> {
  for (let tries = 0; tries < 5; tries += 1)
    try {
      return await change();
    } catch (error) {
      if (!(error instanceof Meanwhile)) throw error;
    }
  throw new ConflictError("The plans changed meanwhile. Save again.");
}

/** What became of them, once the platforms were asked. */
export async function becameOf(
  db: Db,
  taken: readonly Taken[],
): Promise<StoppedPost[]> {
  const rows = await db
    .select()
    .from(post)
    .where(
      or(
        ...taken.map((t) =>
          and(eq(post.videoId, t.videoId), eq(post.platform, t.platform)),
        ),
      ),
    );
  return taken.map((t) => {
    const row = rows.find(
      (r) => r.videoId === t.videoId && r.platform === t.platform,
    );
    return { ...t, what: row ? becameOne(row) : "stopped" };
  });
}

function becameOne(row: typeof post.$inferSelect): StoppedPost["what"] {
  if (row.postedAt) return "online";
  if (isUnsure(row) || leftOf(row)) return "unsure";
  return isExposed(row) ? "there" : "stopped";
}
