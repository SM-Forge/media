import type {
  Calendar,
  CalendarPost,
  CalendarQuery,
  PostPlan,
  PostUpdate,
} from "@media/schema";
import { PLATFORM_LABELS } from "@media/schema";
import {
  and,
  asc,
  desc,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { recordEvent, settlePostNews } from "../activity/events.js";
import type { Db } from "../db/client.js";
import { asset, channel, post, video } from "../db/schema.js";
import { ConflictError, NotFoundError, RejectedError } from "../errors.js";
import { filmOf } from "../storage/space.js";
import type { Tx } from "../pipeline/steps.js";
import { chosenImages } from "../pipeline/thumbnail.js";

/** The finished videos offered for planning. */
const READY_LIMIT = 100;

const postColumns = {
  videoId: post.videoId,
  channelId: video.channelId,
  title: video.title,
  platform: post.platform,
  plannedAt: post.plannedAt,
  postedAt: post.postedAt,
  link: post.link,
};

/**
 * The videos the owner posts by hand (PRD FR-CA-1, FR-CA-3): when each one is
 * due on each platform, and where it went. A post that is out does not move
 * until the owner says it is not out after all.
 */
export class CalendarService {
  constructor(private readonly db: Db) {}

  async read({ from, to, videoId }: CalendarQuery): Promise<Calendar> {
    const shown = this.db
      .select({ id: post.videoId })
      .from(post)
      .where(
        or(
          and(
            gte(post.plannedAt, new Date(from)),
            lt(post.plannedAt, new Date(to)),
          ),
          and(isNull(post.postedAt), lte(post.plannedAt, sql`now()`)),
          videoId ? eq(post.videoId, videoId) : undefined,
        ),
      );
    const rows = await this.db
      .select(postColumns)
      .from(post)
      .innerJoin(video, eq(video.id, post.videoId))
      .innerJoin(channel, eq(channel.id, video.channelId))
      .where(
        and(
          inArray(post.videoId, shown),
          // An archived channel posts nothing more: only what is out stays. Its
          // plan is kept, for when the channel is restored.
          or(
            isNull(channel.archivedAt),
            isNotNull(post.postedAt),
            videoId ? eq(post.videoId, videoId) : undefined,
          ),
        ),
      )
      .orderBy(asc(post.plannedAt), asc(video.title), asc(post.platform));
    const ready = await this.db
      .select({
        videoId: video.id,
        channelId: video.channelId,
        title: video.title,
      })
      .from(video)
      .innerJoin(channel, eq(channel.id, video.channelId))
      .where(
        and(
          eq(video.status, "done"),
          isNull(channel.archivedAt),
          notExists(
            this.db.select().from(post).where(eq(post.videoId, video.id)),
          ),
          // Its files are deleted with time (TRD §9): then nothing is left to post.
          exists(
            this.db
              .select()
              .from(asset)
              .where(and(eq(asset.videoId, video.id), eq(asset.kind, "final"))),
          ),
        ),
      )
      .orderBy(desc(video.createdAt), desc(video.id))
      .limit(READY_LIMIT);
    const thumbnails = await chosenImages(
      this.db,
      [...rows, ...ready].map((v) => v.videoId),
    );
    return {
      posts: rows.map((row) => toPost(row, thumbnails)),
      ready: ready.map((v) => withImage(v, thumbnails)),
    };
  }

  /** Plans, moves or (`plannedAt: null`) takes off; answers with every post of the video. */
  async plan(
    videoId: string,
    { platforms: asked, plannedAt }: PostPlan,
  ): Promise<CalendarPost[]> {
    return this.db.transaction(async (tx) => {
      // Locked, so two changes to one video come one after the other.
      const [v] = await tx
        .select({ status: video.status, channelId: video.channelId })
        .from(video)
        .where(eq(video.id, videoId))
        .for("update");
      if (!v) throw new NotFoundError(`unknown video ${videoId}`);
      const [c] = await tx
        .select({
          platforms: channel.platforms,
          archivedAt: channel.archivedAt,
        })
        .from(channel)
        .where(eq(channel.id, v.channelId));
      const planned = new Map(
        (await tx.select().from(post).where(eq(post.videoId, videoId))).map(
          (p) => [p.platform, p],
        ),
      );
      const platforms = [...new Set(asked)];
      const out = platforms.filter((p) => planned.get(p)?.postedAt);
      if (out.length > 0)
        throw new ConflictError(
          `the video is already posted on ${out.map((p) => PLATFORM_LABELS[p]).join(", ")}`,
        );

      if (plannedAt === null) {
        const gone = platforms.filter((p) => planned.has(p));
        if (gone.length > 0) {
          await tx
            .delete(post)
            .where(
              and(eq(post.videoId, videoId), inArray(post.platform, gone)),
            );
          await recordEvent(tx, {
            type: "post_removed",
            actor: "owner",
            videoId,
            data: { platforms: gone },
          });
        }
      } else {
        if (v.status !== "done")
          throw new ConflictError("only a finished video can be planned");
        if (c!.archivedAt)
          throw new ConflictError("the channel is archived: restore it first");
        const foreign = platforms.filter(
          (p) => !planned.has(p) && !c!.platforms.includes(p),
        );
        if (foreign.length > 0)
          throw new RejectedError(
            `the channel does not post on ${foreign.map((p) => PLATFORM_LABELS[p]).join(", ")}`,
          );
        // Its files may go under the same lock (V12-94). A post already in the
        // calendar can still move: the owner may have the file.
        const film = planned.size === 0 && (await filmOf(tx, videoId));
        if (film && !film.row)
          throw new ConflictError(
            "The film of this video is not stored any more, so it cannot be planned.",
          );
        const at = new Date(plannedAt);
        const changed = platforms.filter(
          (p) => planned.get(p)?.plannedAt.getTime() !== at.getTime(),
        );
        if (changed.length > 0) {
          // A time already past is no news: the owner has just chosen it.
          const said = sql`CASE WHEN ${plannedAt}::timestamptz <= now() THEN now() END`;
          const when = { plannedAt: at, noticedAt: said, remindedAt: said };
          await tx
            .insert(post)
            .values(changed.map((platform) => ({ videoId, platform, ...when })))
            .onConflictDoUpdate({
              target: [post.videoId, post.platform],
              set: when,
            });
          await recordEvent(tx, {
            type: changed.some((p) => planned.has(p))
              ? "post_moved"
              : "post_planned",
            actor: "owner",
            videoId,
            data: { platforms: changed, plannedAt },
          });
        }
      }
      await settlePostNews(tx, videoId);
      return postsOf(tx, videoId);
    });
  }

  /** FR-CA-3: the owner posted it, or did not after all; where it is. */
  async update(
    videoId: string,
    platform: CalendarPost["platform"],
    { posted, link }: PostUpdate,
  ): Promise<CalendarPost[]> {
    return this.db.transaction(async (tx) => {
      // The video first, as in `plan`: the event below needs it too.
      await tx
        .select({ id: video.id })
        .from(video)
        .where(eq(video.id, videoId))
        .for("update");
      const which = and(eq(post.videoId, videoId), eq(post.platform, platform));
      const [p] = await tx.select().from(post).where(which).for("update");
      if (!p)
        throw new NotFoundError(
          `the video is not planned on ${PLATFORM_LABELS[platform]}`,
        );
      const isOut = p.postedAt !== null;
      const out = posted ?? isOut;
      if (link && !out)
        throw new ConflictError("a link belongs to a post that is out");
      await tx
        .update(post)
        .set({
          postedAt: out ? (p.postedAt ?? new Date()) : null,
          link: !out ? null : link === undefined ? p.link : link,
        })
        .where(which);
      if (out !== isOut)
        await recordEvent(tx, {
          type: "post_published",
          actor: "owner",
          videoId,
          data: { platforms: [platform], on: out },
        });
      await settlePostNews(tx, videoId);
      return postsOf(tx, videoId);
    });
  }
}

/** V12-102: a video as it is shown, with its chosen thumbnail. */
const withImage = <T extends { videoId: string }>(
  row: T,
  thumbnails: ReadonlyMap<string, string>,
) => ({ ...row, thumbnailAssetId: thumbnails.get(row.videoId) ?? null });

function toPost(
  row: {
    [K in keyof typeof postColumns]: K extends "plannedAt"
      ? Date
      : K extends "postedAt"
        ? Date | null
        : CalendarPost[K];
  },
  thumbnails: ReadonlyMap<string, string>,
): CalendarPost {
  return {
    ...withImage(row, thumbnails),
    plannedAt: row.plannedAt.toISOString(),
    postedAt: row.postedAt?.toISOString() ?? null,
  };
}

async function postsOf(tx: Tx, videoId: string): Promise<CalendarPost[]> {
  const rows = await tx
    .select(postColumns)
    .from(post)
    .innerJoin(video, eq(video.id, post.videoId))
    .where(eq(post.videoId, videoId))
    .orderBy(asc(post.plannedAt), asc(post.platform));
  const thumbnails = await chosenImages(tx, [videoId]);
  return rows.map((row) => toPost(row, thumbnails));
}
