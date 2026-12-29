import {
  PostingPlatform,
  type PostingChange,
  type PostingOverview,
} from "@media/schema";
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { holdWaiting } from "../autopilot/standing.js";
import { settleHours } from "../autopilot/settle.js";
import type { Db } from "../db/client.js";
import type { Tx } from "../pipeline/steps.js";
import {
  account,
  channel,
  channelPosting,
  post,
  postingRun,
  settings,
  video,
} from "../db/schema.js";
import type { Sending } from "./sending.js";
import { ConflictError } from "../errors.js";
import { editable } from "./connections.js";
import {
  freeHours,
  lockHours,
  PLANNED_STATES,
  postingOf,
  settingsIn,
} from "./planning.js";

/** The next free hours a page offers. */
const NEXT = 3;

/** When and how the channels post, and the one Stop for all (FR-PO-3 to FR-PO-5). */
/** The end of a Stop of posting alone, under the lock of `settings`. */
export async function goOnPosting(tx: Tx): Promise<void> {
  await tx
    .update(settings)
    // An hour that passed meanwhile is asked about, as after the Stop for
    // everything; one that comes at this very moment did not pass in it.
    .set({ postingStopped: false, wentOnAt: new Date(Date.now() - 1) })
    .where(eq(settings.postingStopped, true));
}

export class PostingService {
  constructor(
    private readonly db: Db,
    private readonly sending?: Sending,
  ) {}

  async overview(): Promise<PostingOverview> {
    const [s] = await this.db
      .select({ stopped: settings.postingStopped })
      .from(settings);
    const channels = await this.db
      .select({
        id: channel.id,
        archivedAt: channel.archivedAt,
        list: channel.platforms,
      })
      .from(channel)
      .orderBy(asc(channel.name));
    const accounts = await this.db
      .select({ channelId: account.channelId, platform: account.platform })
      .from(account);
    const planned = await this.db
      .select({
        channelId: video.channelId,
        n: sql`count(distinct ${post.videoId})`.mapWith(Number),
      })
      .from(post)
      .innerJoin(video, eq(video.id, post.videoId))
      .where(and(inArray(post.state, PLANNED_STATES), isNull(post.postedAt)))
      .groupBy(video.channelId);
    const all = await postingOf(this.db);
    const [run] = await this.db.select().from(postingRun);
    const silent = Object.entries(run?.silent ?? {}).sort(([, a], [, b]) =>
      a.localeCompare(b),
    );
    return {
      stuck: await this.stuck(),
      silent: silent.length
        ? {
            since: silent[0]![1],
            platforms: silent.map(([p]) => PostingPlatform.parse(p)),
          }
        : null,
      away:
        run?.awayFrom && run.awayTo
          ? { from: run.awayFrom.toISOString(), to: run.awayTo.toISOString() }
          : null,
      stopped: s?.stopped ?? false,
      channels: await Promise.all(
        channels.map(async ({ id, archivedAt, list }) => {
          const { hours, timeZone, before, noticeHours, lateHours, paused } =
            settingsIn(all, id);
          const own = accounts
            .filter((a) => a.channelId === id)
            .map((a) => a.platform);
          const next = archivedAt
            ? []
            : await freeHours(this.db, id, { hours, timeZone });
          return {
            channelId: id,
            hours,
            timeZone,
            before,
            noticeHours,
            lateHours,
            paused,
            // Where the Studio posts: an account whose platform is not on the
            // channel's list gets nothing (FR-PO-12).
            accounts: PostingPlatform.options.filter(
              (p) => own.includes(p) && list.includes(p),
            ),
            next: next.slice(0, NEXT).map((d) => d.toISOString()),
            planned: planned.find((p) => p.channelId === id)?.n ?? 0,
          };
        }),
      ),
    };
  }

  /** What a platform may still show although it should not go out; of one channel, or of all. */
  async stuck(channelId?: string): Promise<PostingOverview["stuck"]> {
    const rows = await this.db
      .select({
        videoId: post.videoId,
        title: video.title,
        platform: post.platform,
        ref: post.remoteRef,
      })
      .from(post)
      .innerJoin(video, eq(video.id, post.videoId))
      .innerJoin(channel, eq(channel.id, video.channelId))
      .leftJoin(channelPosting, eq(channelPosting.channelId, channel.id))
      .leftJoin(settings, eq(settings.id, 1))
      .where(
        and(
          channelId ? eq(video.channelId, channelId) : undefined,
          inArray(post.platform, [...PostingPlatform.options]),
          or(
            isNotNull(post.stuckAt),
            and(
              isNull(post.postedAt),
              or(
                eq(post.remote, "scheduled"),
                inArray(post.doing, ["publish", "schedule"]),
              ),
              or(
                eq(post.state, "stopped"),
                eq(settings.postingStopped, true),
                eq(channelPosting.paused, true),
                isNotNull(channel.archivedAt),
              ),
            ),
          ),
        ),
      )
      .orderBy(asc(post.plannedAt), asc(video.title), asc(post.platform));
    return rows.map(({ ref, ...row }) => {
      const platform = PostingPlatform.parse(row.platform);
      return {
        ...row,
        platform,
        link: this.sending?.manage(platform, ref) ?? null,
      };
    });
  }

  /** The owner has seen that the Studio was away. */
  async back(): Promise<PostingOverview> {
    await this.db.update(postingRun).set({ awayFrom: null, awayTo: null });
    return this.overview();
  }

  /** The platforms are asked now, not in a minute. */
  async tryNow(): Promise<PostingOverview> {
    await this.sending?.settle({});
    return this.overview();
  }

  /** What is planned keeps its hour, whatever the new hours are. */
  async change(
    channelId: string,
    set: PostingChange,
  ): Promise<PostingOverview> {
    await this.db.transaction(async (tx) => {
      await editable(tx, channelId);
      const { stoppedAt } = await lockHours(tx, channelId);
      await holdWaiting(tx, channelId);
      await settleHours(tx, channelId);
      // Under the Stop of the channel posting stays paused (ADR-M25); a pause
      // asked for now is kept for afterwards.
      if (stoppedAt && "paused" in set && !set.paused)
        throw new ConflictError(
          "This channel is stopped. Let its Autopilot go on first.",
        );
      await tx
        .update(channelPosting)
        .set({
          ...set,
          ...(stoppedAt && "paused" in set && { pausedAlone: true }),
        })
        .where(eq(channelPosting.channelId, channelId));
    });
    // A pause works at once, and a new rule too: what is there early follows.
    await this.sending?.settle({ channelId });
    return this.overview();
  }

  /**
   * Works at once: whatever sends holds this row while it decides. What a
   * platform has already is taken back now, or named in the answer.
   */
  async stop(postingStopped: boolean): Promise<PostingOverview> {
    await this.db.transaction(async (tx) => {
      await tx.insert(settings).values({ id: 1 }).onConflictDoNothing();
      const [now] = await tx
        .select({
          stoppedAt: settings.stoppedAt,
          postingStopped: settings.postingStopped,
        })
        .from(settings)
        .for("update");
      // The Stop for everything stops posting too (ADR-M25): only its own end
      // ends that. Posting stopped as well now stays stopped afterwards.
      if (now!.stoppedAt && !postingStopped)
        throw new ConflictError(
          "Everything is stopped. Let the Autopilot go on first.",
        );
      if (!postingStopped) return now!.postingStopped && goOnPosting(tx);
      await tx.update(settings).set({
        postingStopped,
        ...(now!.stoppedAt && { postingStoppedAlone: true }),
      });
    });
    await this.sending?.settle({});
    return this.overview();
  }
}
