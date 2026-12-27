import { DEFAULT_SETTINGS } from "@media/schema";
import { and, asc, eq, isNull, lt, lte, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { recordEvent } from "../activity/events.js";
import type { Db } from "../db/client.js";
import { channel, post, settings, video } from "../db/schema.js";
import {
  postMessage,
  type NotifyLog,
  type Sender,
} from "../notify/notifications.js";

/** Every minute: a reminder is at most a minute late. */
export const REMINDER_CRON = "* * * * *";

/** A message Telegram did not take is tried again for this long. */
const GIVE_UP = sql`now() - interval '1 day'`;

/** Still to post, and not of the sample workspace (FR-UI-7) nor of an archived channel, which asks for nothing. */
const DUE = and(
  eq(post.state, "hand"),
  isNull(post.postedAt),
  lte(post.plannedAt, sql`now()`),
  sql`NOT EXISTS (SELECT 1 FROM ${video} JOIN ${channel} ON ${channel.id} = ${video.channelId} WHERE ${video.id} = ${post.videoId} AND (${channel.sample} OR ${channel.archivedAt} IS NOT NULL))`,
);

/**
 * PRD FR-CA-2: says that a post is due, in the notification centre and on
 * Telegram, once each. What was said is in the database, so a Studio that was
 * off when the time came says it when it is back, and one that restarts does
 * not say it again.
 */
export class PostReminders {
  constructor(
    private readonly db: Db,
    private readonly send: Sender | undefined,
    private readonly studioUrl: string,
    private readonly log: NotifyLog,
  ) {}

  /** Returns how many messages went out. */
  async run(): Promise<number> {
    await this.notice();
    const [s] = await this.db
      .select({ on: settings.postReminders })
      .from(settings);
    if (!this.send || !(s?.on ?? DEFAULT_SETTINGS.postReminders)) {
      // Not wanted now: turning the reminders on later brings no old ones.
      await this.db
        .update(post)
        .set({ remindedAt: sql`now()` })
        .where(and(DUE, isNull(post.remindedAt)));
      return 0;
    }
    let sent = 0;
    while (await this.next(this.send)) sent += 1;
    return sent;
  }

  private async notice(): Promise<void> {
    const news = and(DUE, isNull(post.noticedAt));
    const videos = await this.db
      .selectDistinct({ id: post.videoId })
      .from(post)
      .where(news);
    for (const { id: videoId } of videos)
      await this.db.transaction(async (tx) => {
        // The video first, as in the calendar: the event needs its row too, and
        // whoever plans it holds the video and wants the posts.
        await tx
          .select({ id: video.id })
          .from(video)
          .where(eq(video.id, videoId))
          .for("key share");
        const rows = await tx
          .update(post)
          .set({ noticedAt: sql`now()` })
          .where(and(news, eq(post.videoId, videoId)))
          .returning({ platform: post.platform });
        // The owner moved it meanwhile, or another run said it.
        if (rows.length === 0) return;
        await recordEvent(tx, {
          type: "post_due",
          actor: "system",
          videoId,
          data: { platforms: rows.map((row) => row.platform) },
        });
      });
  }

  /** One message, for one video at one time; false when none is left or Telegram did not take it. */
  private next(send: Sender): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const waiting = and(
        DUE,
        isNull(post.remindedAt),
        sql`${post.noticedAt} > ${GIVE_UP}`,
      );
      // A message is taken by its first platform only. Another run that has
      // that row is sending the message: taking a later platform of it would
      // have each run wait for the other's row (#245).
      const earlier = alias(post, "earlier");
      const [first] = await tx
        .select()
        .from(post)
        .where(
          and(
            waiting,
            notExists(
              tx
                .select({ platform: earlier.platform })
                .from(earlier)
                .where(
                  and(
                    eq(earlier.videoId, post.videoId),
                    eq(earlier.plannedAt, post.plannedAt),
                    lt(earlier.platform, post.platform),
                    isNull(earlier.postedAt),
                    isNull(earlier.remindedAt),
                    sql`${earlier.noticedAt} > ${GIVE_UP}`,
                  ),
                ),
            ),
          ),
        )
        .orderBy(asc(post.plannedAt), asc(post.videoId), asc(post.platform))
        .limit(1)
        .for("update", { skipLocked: true });
      if (!first) return false;
      const together = and(
        waiting,
        eq(post.videoId, first.videoId),
        eq(post.plannedAt, first.plannedAt),
      );
      const platforms = (
        await tx
          .select({ platform: post.platform })
          .from(post)
          .where(together)
          .orderBy(asc(post.platform))
          .for("update")
      ).map((p) => p.platform);
      const [v] = await tx
        .select({ title: video.title })
        .from(video)
        .where(eq(video.id, first.videoId));
      const ok = await send(
        postMessage(
          { videoId: first.videoId, title: v!.title, platforms },
          this.studioUrl,
        ),
      );
      if (ok)
        await tx
          .update(post)
          .set({ remindedAt: sql`now()` })
          .where(together);
      else
        this.log.warn(
          { event: "post_due", videoId: first.videoId },
          "telegram reminder not sent, tried again in a minute",
        );
      return ok;
    });
  }
}
