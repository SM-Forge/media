import type {
  Calendar,
  CalendarPost,
  CalendarQuery,
  Platform,
  PostAction,
  PostingSettings,
  PostPlan,
  PostState,
  PostStory,
  PostStoryLine,
  PostUpdate,
} from "@media/schema";
import { leaveHours } from "../autopilot/owner-hours.js";
import { brokenBecause } from "../autopilot/checks.js";
import { carry, forgetYes, yesToThese } from "../autopilot/one-yes.js";
import {
  asPost,
  begunBy,
  mayGoOut,
  standingsIn,
  standingsOf,
  under,
  type PostStanding,
} from "../autopilot/standing.js";
import { LEAD_MS, lateAfter, PLATFORM_LABELS, stillComes } from "@media/schema";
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
import { recordVideoHistory } from "../trends/history.js";
import type { Db } from "../db/client.js";
import {
  account,
  asset,
  channel,
  event,
  post,
  settings,
  video,
} from "../db/schema.js";
import type { PgUpdateSetSource } from "drizzle-orm/pg-core";
import { ConflictError, NotFoundError, RejectedError } from "../errors.js";
import {
  freeHours,
  goingOf,
  lockHours,
  isExposed,
  isUnsure,
  leftOf,
  PLANNED_STATES,
  postingOf,
  putAt,
  settingsIn,
  storyLine,
  whoHas,
  type GoingOf,
} from "../posting/planning.js";
import type { Sending } from "../posting/sending.js";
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
  problem: post.problem,
  stuckAt: post.stuckAt,
  remote: post.remote,
  doing: post.doing,
  remoteAt: post.remoteAt,
  story: post.story,
  /** Of its account, where it ends before this hour. */
  accessEndsAt: sql<Date | null>`(select ${account.endsAt} from ${account}
    where ${account.channelId} = ${video.channelId} and ${account.platform} = ${post.platform}
      and ${account.state} = 'connected' and ${account.endsAt} < ${post.plannedAt})`.mapWith(
    account.endsAt,
  ),
};

/** The longest time whose free hours are looked for: a page shows three weeks at most. */
const FREE_MS = 35 * 24 * 60 * 60_000;

/**
 * The calendar (PRD FR-CA-1, FR-CA-3, FR-PO-3 to FR-PO-5): when each video is
 * due on each platform, by hand or by the Studio, and where it went. A post
 * that is out does not move until the owner says it is not out after all.
 */
export class CalendarService {
  constructor(
    private readonly db: Db,
    /** Absent while no platform is connected: then nothing is sent, and nothing is there to take back. */
    private readonly sending?: Sending,
  ) {}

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
    const standings = await standingsIn(
      this.db,
      rows.filter((r) => !r.postedAt),
      Date.now(),
    );
    return {
      posts: rows.map((row) => toPost(row, thumbnails, going, standings)),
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
    const left = await this.db.transaction(async (tx) => {
      const v = await this.open(tx, videoId, platforms);
      await leaveHours(tx, v, plannedAt);
      const left =
        plannedAt === null
          ? await this.takeOff(tx, v)
          : await this.put(tx, v, new Date(plannedAt));
      await settlePostNews(tx, videoId);
      return left ?? [];
    });
    await this.sending?.settle({ videoId });
    if (left.length > 0) await this.afterGivenBack(videoId, left);
    return this.db.transaction((tx) => postsOf(tx, videoId));
  }

  /** Off the calendar, once no platform has it any more: with its row, nobody could take it back. */
  private async afterGivenBack(
    videoId: string,
    platforms: Platform[],
  ): Promise<void> {
    const stays = await this.db.transaction(async (tx) => {
      const v = await this.open(tx, videoId, platforms);
      // Only what is still stopped: the owner can have changed their mind meanwhile.
      const its = platforms
        .map((p) => v.planned.get(p))
        .filter((p) => p?.state === "stopped")
        .map((p) => p!);
      await this.remove(
        tx,
        v,
        its.filter((p) => !p.remote && !p.doing),
      );
      return its.filter((p) => p.remote || p.doing);
    });
    if (stays.length > 0)
      throw new ConflictError(
        `It is stopped, but ${on(stays)} has not given it back yet. The Studio goes on trying: take it off the calendar after that.`,
      );
  }

  /** One post with all that happened to it (FR-PO-10). */
  async story(videoId: string, platform: Platform): Promise<PostStory> {
    return this.db.transaction(async (tx) => {
      const its = (await postsOf(tx, videoId)).find(
        (p) => p.platform === platform,
      );
      const [row] = await tx
        .select({ story: post.story, ref: post.remoteRef })
        .from(post)
        .where(and(eq(post.videoId, videoId), eq(post.platform, platform)));
      if (!its || !row)
        throw new NotFoundError("This post is not on the calendar any more.");
      return {
        post: its,
        story: row.story,
        aiLabel: settingsIn(await postingOf(tx), its.channelId).aiLabel,
        manage:
          platform === "tiktok"
            ? null
            : (this.sending?.manage(platform, row.ref) ??
              its.left?.link ??
              null),
      };
    });
  }

  /** FR-PO-3 to FR-PO-5: the next free hour, the owner's yes, their stop, and that taken back. */
  async act(
    videoId: string,
    { action, platforms }: PostAction,
    /** An answer from elsewhere (FR-NT-3): under the same locks, whether it still fits. */
    still?: (
      tx: Tx,
      its: readonly Row[],
      rules: PostingSettings,
    ) => Promise<void>,
  ): Promise<CalendarPost[]> {
    await this.db.transaction(async (tx) => {
      const v = await this.open(tx, videoId, platforms);
      await still?.(
        tx,
        v.platforms.flatMap((p) => v.planned.get(p) ?? []),
        v.settings,
      );
      switch (action) {
        case "next":
          await this.put(tx, v, await this.nextFree(tx, v));
          break;
        case "resume":
          await this.resume(tx, v);
          break;
        case "approve":
          await this.approve(tx, v);
          break;
        case "stop":
          await this.set(
            tx,
            v,
            this.inState(v, "planned", "handed", "sending", "ask"),
            { state: "stopped", approvedAt: null, retryAt: null },
            "stopped",
          );
          await this.takeYesBack(tx, v);
          break;
        default:
          await this.decide(tx, v, action, still !== undefined);
      }
      await settlePostNews(tx, videoId);
    });
    await this.sending?.settle({ videoId });
    return this.db.transaction((tx) => postsOf(tx, videoId));
  }

  /** What was stopped goes out again only after another yes or another message. */
  private async takeYesBack(tx: Tx, v: Opened): Promise<void> {
    const its = await begunBy(tx, v.videoId);
    if (its) await forgetYes(tx, its, v.platforms);
  }

  /** FR-PO-12: nothing goes, or goes again, where the channel does not post. */
  private listed(v: Opened, its: readonly Platform[] = v.platforms): void {
    const foreign = its.filter((p) => !v.list.includes(p));
    if (foreign.length > 0)
      throw new RejectedError(
        `the channel does not post on ${foreign.map((p) => PLATFORM_LABELS[p]).join(", ")}`,
      );
  }

  private async approve(tx: Tx, v: Opened): Promise<void> {
    this.listed(v);
    if (await begunBy(tx, v.videoId)) throw new ConflictError(WHOLE);
    const its = this.inState(v, "planned", "handed");
    if (
      its.some(
        (p) =>
          Date.now() > lateAfter(p.plannedAt.getTime(), v.settings.lateHours),
      )
    )
      throw new ConflictError(
        "Its hour has passed: give it another one first.",
      );
    await this.set(tx, v, its, { approvedAt: new Date() }, "approved");
    await approvedInHistory(tx, v.videoId, its);
  }

  /** What the owner decides when the Studio cannot, and "Post it now" (FR-PO-6, FR-PO-7). */
  private async decide(
    tx: Tx,
    v: Opened,
    action: "now" | "retry" | "look" | "not_there" | "taken_back",
    /** They answer a message that showed what goes out. */
    shown: boolean,
  ): Promise<void> {
    const its = this.inState(
      v,
      "planned",
      "handed",
      "ask",
      "failed",
      "stopped",
    );
    const changed = () =>
      new ConflictError("This post has changed. Look at it again.");
    if (action === "look") {
      await this.set(tx, v, its, {
        retryAt: null,
        doing: sql`case when ${post.problem} = 'unsure' and ${post.remoteRef} is not null then 'publish' else ${post.doing} end`,
      });
      return;
    }
    if (action === "taken_back") {
      if (
        its.some((p) => !(p.state === "stopped" && isExposed(p)) && !leftOf(p))
      )
        throw changed();
      // Whether it goes out again is another question: "Let it go out after all".
      await this.set(
        tx,
        v,
        its,
        { ...GIVEN_BACK, state: "stopped" },
        "taken_back",
      );
      return;
    }
    if (action === "not_there") {
      if (its.some((p) => p.problem !== "unsure")) throw changed();
      const coming = its.filter(comes);
      if (coming.length > 0)
        throw new ConflictError(
          `${on(coming)} may still put it online by itself. Remove it there and say so, or answer ten minutes after its hour there.`,
        );
    }
    if (action === "retry" && its.some((p) => p.state !== "failed"))
      throw changed();
    if (action !== "not_there") this.known(its);
    if (its.some((p) => p.busyUntil && p.busyUntil.getTime() > Date.now()))
      throw new ConflictError(
        "The Studio is talking to the platform right now. Try again in a minute.",
      );
    await this.mayGo(tx, v);
    // As it was at its hour. A yes, or a message, that does not fit any more is
    // not made to fit here: such a post asks again (ADR-M27).
    const begun = await begunBy(tx, v.videoId);
    const stood = await standingsOf(tx, v.videoId, its, Date.now());
    const mayGo = (p: Row) => !stood || mayGoOut(stood.get(p.platform)!);
    const isYes = begun !== undefined && action === "now" && shown;
    if (action === "now" && !isYes && !its.every(mayGo))
      throw new ConflictError(WHOLE);
    // One instant for all of them, which no other video has.
    const at = new Date();
    await this.set(
      tx,
      v,
      its,
      {
        plannedAt: at,
        approvedAt: null,
        channelId: v.channelId,
        problem: null,
        retryAt: null,
        tries: 0,
        // The owner has looked: the same video is published, which no platform
        // does twice, or a new one is sent where nothing of it is left.
        ...(action === "not_there" && {
          doing: null,
          remoteAt: sql`case when ${post.remote} is not null then ${post.remoteAt} end`,
        }),
        state: sql`case when ${post.remote} = 'scheduled' then 'handed' else 'planned' end`,
      },
      action === "not_there" ? "not_there" : undefined,
    );
    const go = isYes ? its : its.filter(mayGo);
    if (go.length > 0)
      await this.set(
        tx,
        v,
        go,
        { approvedAt: at },
        action === "not_there" ? undefined : "approved",
      );
    // A yes to the whole video is written by `yesToThese`.
    if (!isYes && action !== "not_there" && go.length > 0)
      await approvedInHistory(tx, v.videoId, go);
    if (isYes)
      await yesToThese(
        tx,
        begun,
        its.map((p) => p.platform),
        at,
      );
    else if (begun)
      await carry(
        tx,
        begun,
        its.map(({ platform }) => ({
          platform,
          is: stood!.get(platform)!.is,
        })),
        at,
      );
  }

  /** What the owner asks for at once must be able to go out at once. */
  private async mayGo(tx: Tx, v: Opened): Promise<void> {
    if (!this.sending)
      throw new ConflictError("No platform is connected to this Studio yet.");
    if (v.archived)
      throw new ConflictError("the channel is archived: restore it first");
    this.listed(v);
    const [s] = await tx
      .select({ stopped: settings.postingStopped })
      .from(settings);
    if (s?.stopped)
      throw new ConflictError("All posting is stopped. Switch it on first.");
    if (v.settings.paused)
      throw new ConflictError(
        "Posting is paused for this channel. Switch it on first.",
      );
    const { stopped } = (await goingOf(tx, [v.videoId])).get(v.videoId)!;
    const cannot = stopped.filter((s) => v.platforms.includes(s.platform));
    if (cannot.length > 0)
      throw new ConflictError(
        `${on(cannot)} cannot take this video yet. The calendar says why.`,
      );
  }

  /** Not while it is open whether a post is online already: that is asked first. */
  private known(its: readonly Row[]): void {
    const coming = its.filter(comes);
    if (coming.length > 0)
      throw new ConflictError(
        `${on(coming)} puts it online by itself, and the Studio cannot stop that. Remove it there and say so first.`,
      );
    const unsure = its.filter(isUnsure);
    if (unsure.length > 0)
      throw new ConflictError(
        `Look first whether it is online on ${on(unsure)}.`,
      );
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
      .select({ archivedAt: channel.archivedAt, list: channel.platforms })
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
    return {
      ...v,
      videoId,
      settings,
      archived: c!.archivedAt,
      /** Read under the lock of its hours: whoever takes one off waits, or is seen. */
      list: c!.list,
      planned,
      platforms,
    };
  }

  private inState(v: Opened, ...states: PostState[]) {
    const its = v.platforms.map((p) => v.planned.get(p));
    if (its.some((p) => !p || !states.includes(p.state)))
      throw new ConflictError("This post has changed. Look at it again.");
    return its.map((p) => p!);
  }

  private async set(
    tx: Tx,
    v: Opened,
    posts: readonly { platform: Platform }[],
    change: PgUpdateSetSource<typeof post>,
    what?: PostStoryLine["what"],
  ): Promise<void> {
    await tx
      .update(post)
      .set({
        ...change,
        ...(what && {
          story: sql`${post.story} || ${JSON.stringify([storyLine(what)])}::jsonb`,
        }),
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
    const its = this.inState(v, "stopped");
    // Left out with the question open: it is asked again before anything goes.
    const open = its.filter((p) => p.problem === "unsure");
    if (open.length > 0) {
      await this.set(tx, v, open, { state: "ask" }, "asked");
      return;
    }
    const at = its[0]!.plannedAt;
    const gone =
      at.getTime() <= Date.now() ||
      (await whoHas(tx, { ...v, at })) !== undefined;
    await this.put(tx, v, gone ? await this.nextFree(tx, v) : at, "resumed");
  }

  /** Answers with those a platform must give back first: they are stopped. */
  private async takeOff(tx: Tx, v: Opened): Promise<Platform[]> {
    const its = v.platforms.flatMap((p) => v.planned.get(p) ?? []);
    const there = its.filter((p) => p.remote || p.doing);
    // Stopped first, whatever is open about it: only what left no trace waits for an answer.
    this.known(its.filter((p) => !there.includes(p)));
    await this.remove(
      tx,
      v,
      its.filter((p) => !there.includes(p)),
    );
    if (there.length > 0)
      await this.set(
        tx,
        v,
        there,
        { state: "stopped", approvedAt: null, retryAt: null },
        "stopped",
      );
    await this.takeYesBack(tx, v);
    return there.map((p) => p.platform);
  }

  private async remove(
    tx: Tx,
    v: Opened,
    its: readonly { platform: Platform }[],
  ): Promise<void> {
    const gone = its.map((p) => p.platform);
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
  private async canGo(tx: Tx, v: Opened) {
    const { videoId, planned, platforms } = v;
    this.listed(v);
    const { studio, hand, stopped } = (await goingOf(tx, [videoId])).get(
      videoId,
    )!;
    const byHand = platforms.filter((p) => planned.get(p)?.state === "hand");
    const others = platforms.filter((p) => !byHand.includes(p));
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
    // Nor does the owner post one by hand that may be there already.
    this.known(hand.flatMap((p) => planned.get(p) ?? []));
    // Its files may go under the same lock (V12-94). A post already in the
    // calendar can still move: the owner may have the file.
    const film = await filmOf(tx, videoId);
    if (film && film.broken.length > 0)
      throw new ConflictError(brokenBecause(film.broken));
    if (planned.size === 0 && film && !film.row)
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
      this.known(studio.flatMap((p) => planned.get(p) ?? []));
    }
    const isNew = (p: Platform) =>
      planned.get(p)?.plannedAt.getTime() !== at.getTime() ||
      !["hand", "planned", "handed", "sending"].includes(planned.get(p)!.state);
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
    await this.db.transaction(async (tx) => {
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
          ...(p.state !== "hand" && out !== isOut && tickOf(p, out)),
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
    });
    await this.sending?.settle({ videoId });
    return this.db.transaction((tx) => postsOf(tx, videoId));
  }
}

/** One yes is for the whole of a video the Autopilot made, never for one post (ADR-M27). */
const WHOLE =
  "The Autopilot made this video: say yes on its own page, which shows all that goes out.";

type Row = typeof post.$inferSelect;
const approvedInHistory = (
  tx: Tx,
  videoId: string,
  its: readonly { platform: Platform }[],
) =>
  recordVideoHistory(tx, videoId, {
    kind: "post_approved",
    actor: "owner",
    data: { platforms: its.map((p) => p.platform) },
  });
const on = (its: readonly { platform: Platform }[]) =>
  its.map((p) => PLATFORM_LABELS[p.platform]).join(", ");

/** Left at the platform with an hour that has not surely passed. */
const comes = (p: Row) => stillComes(leftOf(p)?.at ?? null, Date.now());

/** The owner says that nothing of it is on the platform. */
const GIVEN_BACK = {
  remote: null,
  remoteRef: null,
  remoteAt: null,
  remoteTexts: null,
  sealedUpload: null,
  doing: null,
  stuckAt: null,
  problem: null,
  retryAt: null,
} satisfies Partial<Row>;

/**
 * The owner ticks a post of the Studio, or takes the tick off. Ticked, whatever
 * a platform still has of it is taken back. Not out after all: nothing goes out
 * again by itself before the owner says so.
 */
function tickOf(p: Row, out: boolean): Partial<Row> {
  if (out)
    return {
      story: [...p.story, storyLine("posted_by_hand")],
      problem: null,
      retryAt: null,
    };
  const sent = p.remote === "online" || isUnsure(p);
  // Its account went with an hour there: the Studio has nothing to look at.
  const left = p.remote === null && p.remoteAt !== null;
  return {
    state: "ask",
    problem: sent || left ? "unsure" : "late",
    approvedAt: null,
    story: [...p.story, storyLine("asked")],
    ...(sent && !left && { remote: "ready", doing: "publish", calledAt: null }),
  };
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
    [
      K in Exclude<
        keyof typeof postColumns,
        "channelId" | "title" | "accessEndsAt"
      >
    ]: Row[K];
  } & Pick<CalendarPost, "channelId" | "title"> & {
      accessEndsAt: Date | null;
    },
  thumbnails: ReadonlyMap<string, string>,
  going: ReadonlyMap<string, GoingOf>,
  standings: ReadonlyMap<string, ReadonlyMap<Platform, PostStanding>>,
): CalendarPost {
  const standing = standings.get(row.videoId)?.get(row.platform);
  const its = isPending(row) ? going.get(row.videoId) : undefined;
  const { approvedAt } = under(row, { before: "" }, standing).row;
  const { stuckAt, remote, doing, remoteAt, story, accessEndsAt, ...shown } =
    row;
  const left = row.postedAt
    ? null
    : leftOf({ remote, doing, problem: row.problem, remoteAt, story });
  return {
    ...withImage(shown, thumbnails),
    stuck:
      stuckAt !== null ||
      (row.state === "stopped" && isExposed({ remote, doing })),
    left: left && { at: left.at?.toISOString() ?? null, link: left.link },
    plannedAt: row.plannedAt.toISOString(),
    postedAt: row.postedAt?.toISOString() ?? null,
    approvedAt: approvedAt?.toISOString() ?? null,
    ...(standing && { autopilot: asPost(standing) }),
    obstacle: !its
      ? null
      : its.platforms.includes(row.platform)
        ? (its.stopped.find((s) => s.platform === row.platform)?.what ?? null)
        : { type: "off_list" },
    ...(accessEndsAt &&
      !row.postedAt &&
      PLANNED_STATES.includes(row.state) && {
        accessEndsAt: accessEndsAt.toISOString(),
      }),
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
  const standings = await standingsIn(
    tx,
    rows.filter((r) => !r.postedAt),
    Date.now(),
  );
  return rows.map((row) => toPost(row, thumbnails, going, standings));
}
