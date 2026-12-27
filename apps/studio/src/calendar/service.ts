import type {
  Calendar,
  CalendarPost,
  CalendarQuery,
  Platform,
  PostAction,
  PostPlan,
  PostState,
  PostStoryLine,
  PostUpdate,
} from "@media/schema";
import { LEAD_MS, PLATFORM_LABELS } from "@media/schema";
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
import { asset, channel, event, post, video } from "../db/schema.js";
import { ConflictError, NotFoundError, RejectedError } from "../errors.js";
import type { Going } from "../domain/posting.js";
import {
  freeHours,
  goingOf,
  lockHours,
  ON_ITS_WAY,
  postingOf,
  putAt,
  settingsIn,
  storyLine,
  whoHas,
} from "../posting/planning.js";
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
  state: post.state,
  approvedAt: post.approvedAt,
};

/** The longest time whose free hours are looked for: a page shows three weeks at most. */
const FREE_MS = 35 * 24 * 60 * 60_000;

/**
 * The calendar (PRD FR-CA-1, FR-CA-3, FR-PO-3 to FR-PO-5): when each video is
 * due on each platform, by hand or by the Studio, and where it went. A post
 * that is out does not move until the owner says it is not out after all.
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
    const readyIds = ready.map((v) => v.videoId);
    const going = await goingOf(this.db, [
      ...new Set([
        ...rows.filter(isPending).map((r) => r.videoId),
        ...readyIds,
      ]),
    ]);
    const all = await postingOf(this.db);
    // A removal is in the activity; nothing else tells it from never planned.
    const removed = new Set(
      (
        await this.db
          .selectDistinct({ id: event.videoId })
          .from(event)
          .where(
            and(
              inArray(event.videoId, readyIds),
              eq(event.type, "post_removed"),
            ),
          )
      ).map((e) => e.id),
    );
    const hasFree = new Map<string, boolean>();
    for (const id of new Set(ready.map((v) => v.channelId)))
      hasFree.set(
        id,
        (await freeHours(this.db, id, settingsIn(all, id))).length > 0,
      );
    const waits = (v: (typeof ready)[number]) => {
      const { studio, hand, stopped } = going.get(v.videoId)!;
      const [first] = stopped;
      const reason: Calendar["ready"][number]["reason"] =
        studio.length === 0
          ? first
            ? "blocked"
            : "no_account"
          : removed.has(v.videoId)
            ? "taken_off"
            : settingsIn(all, v.channelId).hours.length === 0
              ? "no_hours"
              : hasFree.get(v.channelId)
                ? "free"
                : "full";
      return {
        reason,
        obstacle: reason === "blocked" ? first! : null,
        platforms: [...studio, ...hand],
      };
    };
    return {
      posts: rows.map((row) => toPost(row, thumbnails, going)),
      ready: ready.map((v) => ({ ...withImage(v, thumbnails), ...waits(v) })),
      free: await this.free(all, Date.parse(from), Date.parse(to)),
    };
  }

  /** The free hours in the range, of every channel that has hours. */
  private async free(
    all: Awaited<ReturnType<typeof postingOf>>,
    from: number,
    to: number,
  ): Promise<Calendar["free"]> {
    const channels = await this.db
      .select({ id: channel.id })
      .from(channel)
      .where(isNull(channel.archivedAt));
    const start = Math.max(from, Date.now() + LEAD_MS);
    const end = Math.min(to, start + FREE_MS);
    const found: Calendar["free"] = [];
    for (const { id: channelId } of channels)
      for (const at of await freeHours(
        this.db,
        channelId,
        settingsIn(all, channelId),
        start,
        end,
      ))
        found.push({ channelId, at: at.toISOString() });
    return found.sort((a, b) => a.at.localeCompare(b.at));
  }

  /** Plans, moves or (`plannedAt: null`) takes off; answers with every post of the video. */
  async plan(
    videoId: string,
    { platforms, plannedAt }: PostPlan,
  ): Promise<CalendarPost[]> {
    return this.db.transaction(async (tx) => {
      const v = await this.open(tx, videoId, platforms);
      if (plannedAt === null) await this.takeOff(tx, v);
      else await this.put(tx, v, new Date(plannedAt));
      await settlePostNews(tx, videoId);
      return postsOf(tx, videoId);
    });
  }

  /** FR-PO-3 to FR-PO-5: the next free hour, the owner's yes, their stop, and that taken back. */
  async act(
    videoId: string,
    { action, platforms }: PostAction,
  ): Promise<CalendarPost[]> {
    return this.db.transaction(async (tx) => {
      const v = await this.open(tx, videoId, platforms);
      if (action === "next") await this.put(tx, v, await this.nextFree(tx, v));
      else if (action === "resume") await this.resume(tx, v);
      else {
        const its = this.inState(v, "planned");
        if (
          action === "approve" &&
          its.some(
            (p) =>
              Date.now() >
              p.plannedAt.getTime() + v.settings.lateHours * 60 * 60_000,
          )
        )
          throw new ConflictError(
            "Its hour has passed: give it another one first.",
          );
        await this.set(
          tx,
          v,
          its,
          action === "approve"
            ? { approvedAt: new Date() }
            : { state: "stopped", approvedAt: null },
          action === "approve" ? "approved" : "stopped",
        );
      }
      await settlePostNews(tx, videoId);
      return postsOf(tx, videoId);
    });
  }

  /** Locks the video, then its channel's hours, and says what is planned. */
  private async open(tx: Tx, videoId: string, asked: readonly Platform[]) {
    // Locked, so two changes to one video come one after the other.
    const [v] = await tx
      .select({ status: video.status, channelId: video.channelId })
      .from(video)
      .where(eq(video.id, videoId))
      .for("update");
    if (!v) throw new NotFoundError(`unknown video ${videoId}`);
    const settings = await lockHours(tx, v.channelId);
    const [c] = await tx
      .select({ archivedAt: channel.archivedAt })
      .from(channel)
      .where(eq(channel.id, v.channelId));
    const planned = new Map(
      (await tx.select().from(post).where(eq(post.videoId, videoId))).map(
        (p) => [p.platform, p],
      ),
    );
    const platforms = [...new Set(asked)];
    const which = (test: (p: typeof post.$inferSelect) => boolean) =>
      platforms
        .filter((p) => planned.has(p) && test(planned.get(p)!))
        .map((p) => PLATFORM_LABELS[p])
        .join(", ");
    const out = which((p) => p.postedAt !== null);
    if (out) throw new ConflictError(`the video is already posted on ${out}`);
    // #369: taking it back from a platform, or giving it another hour there.
    const going = which((p) => ON_ITS_WAY.includes(p.state));
    if (going)
      throw new ConflictError(
        `This video is already on its way to ${going}, so it cannot change there now.`,
      );
    return {
      ...v,
      videoId,
      settings,
      archived: c!.archivedAt,
      planned,
      platforms,
    };
  }

  private inState(v: Opened, state: PostState) {
    const its = v.platforms.map((p) => v.planned.get(p));
    if (its.some((p) => p?.state !== state))
      throw new ConflictError("This post has changed. Look at it again.");
    return its.map((p) => p!);
  }

  private async set(
    tx: Tx,
    v: Opened,
    posts: readonly { platform: Platform }[],
    change: Partial<typeof post.$inferInsert>,
    what: PostStoryLine["what"],
  ): Promise<void> {
    await tx
      .update(post)
      .set({
        ...change,
        story: sql`${post.story} || ${JSON.stringify([storyLine(what)])}::jsonb`,
      })
      .where(
        and(
          eq(post.videoId, v.videoId),
          inArray(
            post.platform,
            posts.map((p) => p.platform),
          ),
        ),
      );
  }

  private async nextFree(tx: Tx, v: Opened): Promise<Date> {
    const [at] = await freeHours(tx, v.channelId, v.settings);
    if (!at)
      throw new ConflictError(
        v.settings.hours.length
          ? "This channel has no free hour in the next 4 weeks. Add an hour, or pick a time just for this video."
          : "This channel has no posting hours yet. Set them, or pick a time just for this video.",
      );
    return at;
  }

  /** Its own hour again, or the next free one when that is gone. */
  private async resume(tx: Tx, v: Opened): Promise<void> {
    const at = this.inState(v, "stopped")[0]!.plannedAt;
    const gone =
      at.getTime() <= Date.now() ||
      (await whoHas(tx, { ...v, at })) !== undefined;
    await this.put(tx, v, gone ? await this.nextFree(tx, v) : at, "resumed");
  }

  private async takeOff(tx: Tx, v: Opened): Promise<void> {
    const gone = v.platforms.filter((p) => v.planned.has(p));
    if (gone.length === 0) return;
    await tx
      .delete(post)
      .where(and(eq(post.videoId, v.videoId), inArray(post.platform, gone)));
    await recordEvent(tx, {
      type: "post_removed",
      actor: "owner",
      videoId: v.videoId,
      data: { platforms: gone },
    });
  }

  /**
   * Who sends it to each platform. One already planned stays with whom it was;
   * a new one is the Studio's where there is an account that can take it.
   */
  private async canGo(tx: Tx, { videoId, planned, platforms }: Opened) {
    const { studio, hand, stopped } = (await goingOf(tx, [videoId])).get(
      videoId,
    )!;
    const byHand = platforms.filter((p) => planned.get(p)?.state === "hand");
    const others = platforms.filter((p) => !byHand.includes(p));
    const foreign = others.filter(
      (p) =>
        !planned.has(p) &&
        !hand.includes(p) &&
        ![...studio, ...stopped.map((s) => s.platform)].some((s) => s === p),
    );
    if (foreign.length > 0)
      throw new RejectedError(
        `the channel does not post on ${foreign.map((p) => PLATFORM_LABELS[p]).join(", ")}`,
      );
    const cannot = others.filter(
      (p) => !planned.has(p) && stopped.some((s) => s.platform === p),
    );
    if (cannot.length > 0)
      throw new ConflictError(
        `${cannot.map((p) => PLATFORM_LABELS[p]).join(", ")} cannot take this video yet. Its publish pack says why.`,
      );
    return {
      // One that is planned moves with what is in its way: the page says it.
      studio: [...studio, ...stopped.map((s) => s.platform)].filter((p) =>
        others.includes(p),
      ),
      // One the Studio was to post, whose account is gone, is the owner's now.
      hand: platforms.filter((p) => byHand.includes(p) || hand.includes(p)),
    };
  }

  private async put(
    tx: Tx,
    v: Opened,
    at: Date,
    what: "moved" | "resumed" = "moved",
  ): Promise<void> {
    const { videoId, planned, platforms } = v;
    if (v.status !== "done")
      throw new ConflictError("only a finished video can be planned");
    if (v.archived)
      throw new ConflictError("the channel is archived: restore it first");
    const { studio, hand } = await this.canGo(tx, v);
    // Its files may go under the same lock (V12-94). A post already in the
    // calendar can still move: the owner may have the file.
    const film = planned.size === 0 && (await filmOf(tx, videoId));
    if (film && !film.row)
      throw new ConflictError(
        "The film of this video is not stored any more, so it cannot be planned.",
      );
    if (studio.length > 0) {
      if (at.getTime() <= Date.now())
        throw new ConflictError("This hour has passed. Choose a later one.");
      const other = await whoHas(tx, { ...v, at });
      if (other)
        throw new ConflictError(
          `“${other}” has this hour already. Choose another one.`,
        );
      const unsure = studio.filter((p) => planned.get(p)?.remoteRef);
      if (unsure.length > 0)
        throw new ConflictError(
          `Look first whether it is online on ${unsure.map((p) => PLATFORM_LABELS[p]).join(", ")}.`,
        );
    }
    const isNew = (p: Platform) =>
      planned.get(p)?.plannedAt.getTime() !== at.getTime() ||
      !["hand", "planned"].includes(planned.get(p)!.state);
    const changed = platforms.filter(isNew);
    if (changed.length === 0) return;
    await putAt(tx, {
      ...v,
      at,
      studio: studio.filter(isNew),
      hand: hand.filter(isNew),
      what,
    });
    await recordEvent(tx, {
      type: changed.some((p) => planned.has(p)) ? "post_moved" : "post_planned",
      actor: "owner",
      videoId,
      data: { platforms: changed, plannedAt: at.toISOString() },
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
          ...(out &&
            !isOut &&
            p.state !== "hand" && {
              story: [...p.story, storyLine("posted_by_hand")],
            }),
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

type Opened = Awaited<ReturnType<CalendarService["open"]>>;

/** Still to be sent by the Studio: what stops it matters. */
const isPending = (p: { state: PostState; postedAt: Date | null }) =>
  p.state !== "hand" && p.postedAt === null;

/** V12-102: a video as it is shown, with its chosen thumbnail. */
const withImage = <T extends { videoId: string }>(
  row: T,
  thumbnails: ReadonlyMap<string, string>,
) => ({ ...row, thumbnailAssetId: thumbnails.get(row.videoId) ?? null });

function toPost(
  row: {
    [K in keyof typeof postColumns]: K extends "plannedAt"
      ? Date
      : K extends "postedAt" | "approvedAt"
        ? Date | null
        : CalendarPost[K];
  },
  thumbnails: ReadonlyMap<string, string>,
  going: ReadonlyMap<string, Going>,
): CalendarPost {
  return {
    ...withImage(row, thumbnails),
    plannedAt: row.plannedAt.toISOString(),
    postedAt: row.postedAt?.toISOString() ?? null,
    approvedAt: row.approvedAt?.toISOString() ?? null,
    obstacle:
      (isPending(row) &&
        going.get(row.videoId)?.stopped.find((s) => s.platform === row.platform)
          ?.what) ||
      null,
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
  const going = await goingOf(tx, rows.some(isPending) ? [videoId] : []);
  return rows.map((row) => toPost(row, thumbnails, going));
}
