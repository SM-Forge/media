import {
  lateAfter,
  LEAD_MS,
  PLAN_DAYS,
  PostingPlatform,
  type OneYes as Offer,
  type OneYesAnswer,
  type OneYesState,
  type Platform,
  type WaitingForYes,
  type YesReason,
} from "@media/schema";
import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notExists,
  notInArray,
  or,
  sql,
  exists,
} from "drizzle-orm";
import { recordEvent, settlePostNews } from "../activity/events.js";
import { recordVideoHistory } from "../trends/history.js";
import type { Db } from "../db/client.js";
import {
  autopilotStart,
  autopilotDecision,
  channel,
  post,
  settings,
  step,
  video,
} from "../db/schema.js";
import { hoursBetween } from "../domain/posting.js";
import { transition } from "../domain/index.js";
import type { Standing } from "../domain/one-yes.js";
import { ConflictError, NotFoundError } from "../errors.js";
import type { StepRow, Tx } from "../pipeline/steps.js";
import {
  allPieces,
  hashOf,
  piecesIn,
  seenIn,
  seenOf,
  type Pieces,
} from "../posting/outgoing.js";
import {
  freeHours,
  goingOf,
  isExposed,
  mayStillPublish,
  isUnsure,
  leftOf,
  lockHours,
  putAt,
  storyLine,
  whoHas,
} from "../posting/planning.js";
import type { Sending } from "../posting/sending.js";
import { brokenBecause } from "./checks.js";
import { logDecision } from "./log.js";
import { lockAutopilot } from "./settings.js";
import {
  askedOf,
  begunBy,
  rulesOf,
  standOn,
  type Begun,
  type RulesOf,
} from "./standing.js";
import { readStops } from "./stop.js";

// The one yes for a finished video of the Autopilot (PRD FR-AP-5, ADR-M27). Its
// final and its pack pass their gates by themselves, so that there is something to
// show; nothing of it goes out before `standing.ts` says so. Locks, as everywhere:
// the video, the channel's hours, posts, `settings`, `autopilot_channel`.

type PostRow = typeof post.$inferSelect;
const ORDER: readonly Platform[] = [...PostingPlatform.options, "tiktok"];
const DAY = 24 * 60 * 60_000;

const CHANGED =
  "This has changed since you looked, so nothing was approved. Look at it again.";

/** A free hour for a video of the Autopilot: not one the owner has just left empty with a No. */
async function nextHour(
  db: Db | Tx,
  channelId: string,
  posting: RulesOf["posting"],
): Promise<Date | undefined> {
  const free = await freeHours(db, channelId, posting);
  const empty = await leftEmpty(db, channelId);
  return free.find((h) => !empty.has(h.getTime()));
}

/**
 * The hours to come that stay empty because the owner said no to the Autopilot's
 * video for them. For the Autopilot only: the owner can fill them by hand.
 */
export async function leftEmpty(
  db: Db | Tx,
  channelId: string,
): Promise<ReadonlySet<number>> {
  const rows = await db
    .selectDistinct({ at: post.plannedAt })
    .from(post)
    .innerJoin(video, eq(video.id, post.videoId))
    .innerJoin(autopilotStart, eq(autopilotStart.videoId, video.id))
    .where(
      and(
        eq(video.channelId, channelId),
        eq(post.state, "stopped"),
        gte(post.plannedAt, new Date(Date.now())),
        lt(post.plannedAt, new Date(Date.now() + PLAN_DAYS * DAY)),
      ),
    );
  // The row outlives a deleted video, and so does the owner's No to its hour.
  const refused = await db
    .select({ at: autopilotStart.hour })
    .from(autopilotStart)
    .where(
      and(
        eq(autopilotStart.channelId, channelId),
        isNotNull(autopilotStart.noAt),
        gte(autopilotStart.hour, new Date(Date.now())),
      ),
    );
  return new Set([...rows, ...refused].map((r) => r.at!.getTime()));
}

const save = (
  tx: Tx,
  videoId: string,
  change: Partial<typeof autopilotStart.$inferInsert>,
) =>
  tx
    .update(autopilotStart)
    .set(change)
    .where(eq(autopilotStart.videoId, videoId));

interface About {
  videoId: string;
  channelId: string;
  title: string;
  hour: Date | null;
}

/** It waits for a yes from now on, whatever is set later. Logged only where that is news. */
async function nowWaits(tx: Tx, its: About, why: YesReason): Promise<void> {
  await lockAutopilot(tx, its.channelId);
  const [row] = await tx
    .update(autopilotStart)
    .set({ waits: why })
    .where(
      and(
        eq(autopilotStart.videoId, its.videoId),
        // Made again after a change: that it has no hour any more says more.
        or(
          isNull(autopilotStart.waits),
          why === "missed" || why === "no_hour" ? sql`true` : undefined,
        ),
      ),
    )
    .returning({ id: autopilotStart.id });
  if (row) await logWaits(tx, its, why);
}

async function logWaits(tx: Tx, its: About, why: YesReason): Promise<void> {
  if (why === "mode" || why === "changed") return;
  const about = {
    channelId: its.channelId,
    videoId: its.videoId,
    ...(its.hour && { hour: its.hour }),
  };
  if (why === "not_told")
    await logDecision(tx, {
      ...about,
      kind: "not_told",
      details: { title: its.title },
    });
  else
    await logDecision(tx, {
      ...about,
      kind: "yes_needed",
      details: { title: its.title, why },
    });
}

/**
 * A video of the Autopilot has just been finished: it takes the hour it was made
 * for, or the next free one if it had none. An hour that has passed, or that the
 * owner gave away, stays lost: only the owner chooses another one. Undefined: the
 * owner began the video, so it goes the usual way. Else what is left to do once the
 * log says that it was made: to say there that it waits.
 */
export async function planByItself(
  tx: Tx,
  v: { id: string; channelId: string; title: string },
): Promise<(() => Promise<void>) | undefined> {
  const its = await begunBy(tx, v.id);
  if (!its) return undefined;
  const [c] = await tx
    .select({ archivedAt: channel.archivedAt, sample: channel.sample })
    .from(channel)
    .where(eq(channel.id, v.channelId));
  if (!c || c.archivedAt || c.sample) return async () => {};
  await lockHours(tx, v.channelId);
  const rules = await rulesOf(tx, v.channelId, v.id);
  const own = its.hour;
  const lost =
    own !== null &&
    (own.getTime() <= Date.now() ||
      // Only a planner reservation follows the schedule. An explicit hour can be outside it.
      (!hoursBetween(rules.posting, +own, +own + 1).length &&
        (await tx.$count(
          autopilotDecision,
          and(
            eq(autopilotDecision.kind, "hour_filled"),
            eq(autopilotDecision.videoId, v.id),
            eq(autopilotDecision.hour, own),
          ),
        )) > 0) ||
      (await whoHas(tx, {
        videoId: v.id,
        channelId: v.channelId,
        at: own,
      })) !== undefined);
  const at = lost
    ? undefined
    : (own ?? (await nextHour(tx, v.channelId, rules.posting)));
  const before = its.sensitive ? "yes" : rules.settings.before;
  const why = ((): YesReason | undefined => {
    if (lost) return "missed";
    if (!at) return "no_hour";
    if (!rules.on) return "off";
    if (before === "yes") return "mode";
    return rules.first ? "first" : undefined;
  })();
  const { studio, hand } = (await goingOf(tx, [v.id])).get(v.id)!;
  // Without an account nothing can go out by itself: the owner says when.
  const byHand = studio.length === 0;
  if (at) await save(tx, v.id, { hour: at });
  if (at && !byHand) {
    // What the owner posts by hand is planned with their yes, or once they were told.
    const both = why === undefined && before === "nothing" ? hand : [];
    await putAt(tx, {
      videoId: v.id,
      channelId: v.channelId,
      at,
      studio,
      hand: both,
    });
    await recordEvent(tx, {
      type: "post_planned",
      actor: "system",
      videoId: v.id,
      data: { platforms: [...studio, ...both], plannedAt: at.toISOString() },
    });
  }
  const waits = why ?? (byHand ? "mode" : undefined);
  return async () => {
    if (waits)
      await nowWaits(
        tx,
        {
          videoId: v.id,
          channelId: v.channelId,
          title: v.title,
          hour: at ?? own,
        },
        waits,
      );
  };
}

/** Everything about one video, as it is now. */
interface Look {
  its: Begun;
  v: { status: string; channelId: string; title: string };
  rules: RulesOf;
  open: PostRow[];
  pieces: Pieces;
  offer: Offer;
  /** Why nothing of it can get a yes now. `offer.cannot` says more: also what it waits for itself. */
  blocked: string | null;
}

const isActive = (p: PostRow) =>
  p.state === "planned" || p.state === "handed" || p.state === "sending";

export class OneYes {
  constructor(
    private readonly db: Db,
    /** Absent: nothing is posted by the Studio. */
    private readonly sending?: Pick<Sending, "settle">,
  ) {}

  async offer(videoId: string): Promise<Offer> {
    return (await this.db.transaction((tx) => this.look(tx, videoId))).offer;
  }

  /** The finished videos that go out only with a yes, or whose hour has passed. */
  async waiting(): Promise<WaitingForYes> {
    const its = this.db
      .select({ one: sql`1` })
      .from(post)
      .where(eq(post.videoId, video.id));
    const rows = await this.db
      .select({ id: video.id })
      .from(autopilotStart)
      .innerJoin(video, eq(video.id, autopilotStart.videoId))
      .innerJoin(channel, eq(channel.id, video.channelId))
      .where(
        and(
          eq(video.status, "done"),
          isNull(channel.archivedAt),
          or(
            and(isNull(autopilotStart.noAt), notExists(its)),
            exists(
              this.db
                .select({ one: sql`1` })
                .from(post)
                .where(
                  and(
                    eq(post.videoId, video.id),
                    isNull(post.postedAt),
                    ne(post.state, "stopped"),
                  ),
                ),
            ),
          ),
        ),
      )
      .orderBy(asc(autopilotStart.id));
    const found: WaitingForYes = [];
    for (const { id } of rows) {
      const o = await this.offer(id).catch((error: unknown) => {
        // Deleted meanwhile.
        if (error instanceof NotFoundError) return undefined;
        throw error;
      });
      if (!o || (o.state !== "waits" && o.state !== "late")) continue;
      const { videoId, channelId, title, state, why, hour, next } = o;
      found.push({
        ...{ videoId, channelId, title, state, why, hour, next },
        cannot: o.cannot,
        seen: o.seen,
        coverAssetId: o.coverAssetId,
        durationMs: o.film?.durationMs ?? null,
      });
    }
    const when = (o: WaitingForYes[number]) => o.hour ?? o.next ?? "9";
    return found.sort((a, b) => when(a).localeCompare(when(b)));
  }

  /**
   * The owner's yes: the film, the cover, the texts and the hour, together or not
   * at all. Said twice, it is said once. `seen` stands for what they were shown.
   */
  async yes(videoId: string, { seen, at }: OneYesAnswer): Promise<Offer> {
    return this.say(videoId, at, ({ offer }) => {
      if (offer.seen !== seen) throw new ConflictError(CHANGED);
    });
  }

  /** From the message in Telegram: it named these platforms, each with its hash, and this hour. A yes to them, and to no other. */
  async yesTo(
    videoId: string,
    message: { at: Date; seen: Partial<Record<Platform, string>> },
  ): Promise<Offer> {
    const { at, seen } = message;
    return this.say(
      videoId,
      at.toISOString(),
      ({ its, rules, open }, pieces) => {
        const now = Date.now();
        for (const [platform, asked] of Object.entries(seen)) {
          const p = open.find((x) => x.platform === platform);
          if (!p || !isActive(p) || p.plannedAt.getTime() !== at.getTime())
            throw new ConflictError(CHANGED);
          const is = seenIn(pieces, p.platform, p.plannedAt);
          if (
            askedOf(its, p.platform, is) !== asked ||
            standOn(its, rules, p.platform, is, p.plannedAt, now).is !==
              "waits" ||
            now > lateAfter(at.getTime(), rules.posting.lateHours)
          )
            throw new ConflictError(CHANGED);
        }
      },
      Object.keys(seen) as Platform[],
    );
  }

  private async say(
    videoId: string,
    asked: string,
    check: (l: Look, pieces: Pieces) => void,
    /** To these only; else to all that is shown. */
    only?: readonly Platform[],
  ): Promise<Offer> {
    await this.db.transaction(async (tx) => {
      const l = await this.locked(tx, videoId);
      const { offer, v } = l;
      check(l, l.pieces);
      // What another platform waits for is no reason against this one.
      const cannot = only ? l.blocked : offer.cannot;
      if (cannot) throw new ConflictError(cannot);
      if (offer.state === "approved" && sameHour(asked, offer.hour)) return;
      const past = !offer.hour || Date.parse(offer.hour) <= Date.now();
      const at = ((): Date | undefined => {
        if (only) return undefined;
        // Its own hour, and one that passed not too long ago: then it goes out at once.
        if (sameHour(asked, offer.hour) && offer.state !== "late")
          return undefined;
        if (asked === "now" && past) return new Date();
        if (asked !== "now" && sameHour(asked, offer.next))
          return new Date(asked);
        throw new ConflictError(
          offer.state === "late"
            ? "Its hour has passed: choose when it goes out."
            : CHANGED,
        );
      })();
      // What the owner posts by hand is planned with the first hour of the others.
      if (!only || sameHour(asked, offer.hour)) await this.put(tx, l, at, only);
      const rows = await tx
        .select()
        .from(post)
        .where(
          and(
            eq(post.videoId, videoId),
            isNull(post.postedAt),
            // Left out in the calendar: it was not shown, so this is no yes to it.
            ne(post.state, "stopped"),
          ),
        );
      const its = rows.filter(
        (p) =>
          !only ||
          only.includes(p.platform) ||
          // By hand: planned just now, or at the same hour.
          (p.state === "hand" && sameHour(asked, p.plannedAt.toISOString())),
      );
      const yes: NonNullable<Begun["yes"]> = { ...l.its.yes };
      for (const { platform, plannedAt } of its)
        yes[platform] = seenIn(l.pieces, platform, plannedAt);
      const hour = at ?? new Date(only ? asked : offer.hour!);
      await save(tx, videoId, { yes, yesAt: new Date(), noAt: null, hour });
      await tx
        .update(post)
        .set({
          approvedAt: new Date(),
          story: sql`${post.story} || ${JSON.stringify([storyLine("approved")])}::jsonb`,
        })
        .where(
          and(
            eq(post.videoId, videoId),
            isNull(post.postedAt),
            notInArray(post.state, ["hand", "stopped"]),
            inArray(
              post.platform,
              its.map((p) => p.platform),
            ),
          ),
        );
      await this.approveSteps(tx, videoId);
      await lockAutopilot(tx, v.channelId);
      await logDecision(tx, {
        kind: "approved",
        channelId: v.channelId,
        videoId,
        hour,
        details: { title: v.title },
      });
      await recordVideoHistory(tx, videoId, {
        kind: "post_approved",
        actor: "owner",
        data: {
          platforms: its.map((p) => p.platform),
          hour: hour.toISOString(),
        },
      });
      await settlePostNews(tx, videoId);
    });
    await this.sending?.settle({ videoId });
    return this.offer(videoId);
  }

  /** The steps passed by themselves; the owner's yes to them is on record too. */
  private async approveSteps(tx: Tx, videoId: string): Promise<void> {
    const steps = await tx
      .select({ kind: step.kind, version: step.version })
      .from(step)
      .where(
        and(
          eq(step.videoId, videoId),
          eq(step.status, "approved"),
          inArray(step.kind, ["final", "publish_pack"]),
        ),
      )
      .orderBy(asc(step.version));
    for (const [kind, version] of new Map(
      steps.map((s) => [s.kind, s.version]),
    ))
      await recordEvent(tx, {
        type: "step_approved",
        actor: "owner",
        videoId,
        step: { kind, version },
      });
  }

  /** Every platform of the offer at its hour. `at` undefined: the one each has. */
  private async put(
    tx: Tx,
    { offer, open, v }: Look,
    at: Date | undefined,
    /** Of the Studio's: only these. */
    only?: readonly Platform[],
  ): Promise<void> {
    const { videoId, channelId } = offer;
    const own = offer.hour ? new Date(offer.hour) : undefined;
    const groups = new Map<
      number,
      { studio: PostingPlatform[]; hand: Platform[]; resumed: boolean }
    >();
    for (const { platform, by } of offer.platforms) {
      if (by === "none") continue;
      if (only && by === "studio" && !only.includes(platform)) continue;
      const row = open.find((p) => p.platform === platform);
      const active = row && (isActive(row) || row.state === "hand");
      const to = at ?? (active ? row.plannedAt : own!);
      if (active && row.plannedAt.getTime() === to.getTime()) continue;
      const g = groups.get(to.getTime()) ?? {
        studio: [],
        hand: [],
        resumed: row?.state === "stopped",
      };
      groups.set(to.getTime(), g);
      if (by === "studio") g.studio.push(platform as PostingPlatform);
      else g.hand.push(platform);
    }
    for (const [ms, { studio, hand, resumed }] of groups) {
      const to = new Date(ms);
      const other =
        studio.length > 0 && (await whoHas(tx, { videoId, channelId, at: to }));
      if (other)
        throw new ConflictError(
          `“${other}” has this hour already. Choose another one.`,
        );
      await putAt(tx, {
        videoId,
        channelId: v.channelId,
        at: to,
        studio,
        hand,
        what: resumed ? "resumed" : "moved",
      });
      await recordEvent(tx, {
        type: open.length > 0 ? "post_moved" : "post_planned",
        actor: "owner",
        videoId,
        data: { platforms: [...studio, ...hand], plannedAt: to.toISOString() },
      });
    }
  }

  /**
   * Not this one. A No always counts, also under a Stop and after a yes, until the
   * film is online. The video stays, and its hour stays empty.
   */
  async no(videoId: string): Promise<Offer> {
    await this.db.transaction(async (tx) => {
      const { its, v, open, offer } = await this.locked(tx, videoId);
      if (offer.state === "no" && its.noAt) {
        await save(tx, videoId, { refused: refusedOnceMore(its) });
        return;
      }
      if (v.status !== "done" || offer.state === "posted")
        throw new ConflictError(
          v.status === "done"
            ? "Too late: this is online already."
            : "This video is not finished yet.",
        );
      const studio = open.filter((p) => p.state !== "hand");
      if (studio.length > 0)
        await tx
          .update(post)
          .set({
            state: "stopped",
            approvedAt: null,
            retryAt: null,
            story: sql`${post.story} || ${JSON.stringify([storyLine("stopped")])}::jsonb`,
          })
          .where(
            and(
              eq(post.videoId, videoId),
              ne(post.state, "stopped"),
              inArray(
                post.platform,
                studio.map((p) => p.platform),
              ),
            ),
          );
      await tx
        .delete(post)
        .where(
          and(
            eq(post.videoId, videoId),
            eq(post.state, "hand"),
            isNull(post.postedAt),
          ),
        );
      await save(tx, videoId, {
        yes: null,
        yesAt: null,
        told: null,
        toldAt: null,
        noAt: new Date(),
        // Only a yes brings it back.
        waits: its.waits ?? "mode",
        refused: refusedOnceMore(its),
        // For the hour to stay empty also once the video is deleted.
        hour: offer.hour ? new Date(offer.hour) : its.hour,
      });
      await lockAutopilot(tx, v.channelId);
      await logDecision(tx, {
        kind: "declined",
        channelId: v.channelId,
        videoId,
        ...(offer.hour && { hour: new Date(offer.hour) }),
        details: { title: v.title },
      });
      await recordVideoHistory(tx, videoId, {
        kind: "declined",
        actor: "owner",
        ...(offer.hour && {
          data: { hour: new Date(offer.hour).toISOString() },
        }),
      });
      await settlePostNews(tx, videoId);
    });
    await this.sending?.settle({ videoId });
    return this.offer(videoId);
  }

  /**
   * "Change something" about the film: the video is back where a film waits for
   * its owner, with all that can be done there. Its hour is kept for it. Another
   * cover or text needs none of this: they change on a finished video too.
   */
  async change(videoId: string): Promise<Offer> {
    await this.db.transaction(async (tx) => {
      const { its, v, open, offer } = await this.locked(tx, videoId);
      if (offer.state === "making") return;
      const rows = await tx
        .select()
        .from(post)
        .where(eq(post.videoId, videoId));
      if (v.status !== "done" || rows.some((p) => p.postedAt))
        throw new ConflictError(
          "This video is online already, so its film cannot change.",
        );
      const busy = Date.now();
      if (
        open.some(
          (p) =>
            p.remote ||
            p.doing ||
            leftOf(p) ||
            (p.busyUntil && p.busyUntil.getTime() > busy),
        )
      )
        throw new ConflictError(
          "A platform has this video already. Say “Not this one” first, then change it.",
        );
      const [final] = await tx
        .select()
        .from(step)
        .where(
          and(
            eq(step.videoId, videoId),
            eq(step.kind, "final"),
            eq(step.status, "approved"),
          ),
        )
        .orderBy(sql`${step.version} desc`)
        .limit(1);
      if (!final) throw new ConflictError("This video has no film to change.");
      await tx.delete(post).where(eq(post.videoId, videoId));
      if (rows.length > 0)
        await recordEvent(tx, {
          type: "post_removed",
          actor: "owner",
          videoId,
          data: { platforms: rows.map((p) => p.platform) },
        });
      await reopen(tx, final);
      await save(tx, videoId, {
        ended: null,
        // The owner has not seen the film to come: no setting lets it go.
        waits: "changed",
        refused: refusedOnceMore(its),
        yes: null,
        yesAt: null,
        told: null,
        toldAt: null,
        noAt: null,
        hour: offer.hour ? new Date(offer.hour) : null,
      });
      await lockAutopilot(tx, v.channelId);
      await logDecision(tx, {
        kind: "changing",
        channelId: v.channelId,
        videoId,
        ...(offer.hour && { hour: new Date(offer.hour) }),
        details: { title: v.title },
      });
    });
    return this.offer(videoId);
  }

  private async locked(tx: Tx, videoId: string): Promise<Look> {
    const [v] = await tx
      .select({ channelId: video.channelId })
      .from(video)
      .where(eq(video.id, videoId))
      .for("update");
    if (!v) throw new NotFoundError(`unknown video ${videoId}`);
    await lockHours(tx, v.channelId);
    await tx
      .select({ platform: post.platform })
      .from(post)
      .where(eq(post.videoId, videoId))
      .for("update");
    // A Stop pressed at this moment is before all of this, or after it.
    await readStops(tx, v.channelId);
    return this.look(tx, videoId);
  }

  private async look(tx: Tx, videoId: string): Promise<Look> {
    const its = await begunBy(tx, videoId);
    const [v] = await tx
      .select({
        status: video.status,
        channelId: video.channelId,
        title: video.title,
        archivedAt: channel.archivedAt,
      })
      .from(video)
      .innerJoin(channel, eq(channel.id, video.channelId))
      .where(eq(video.id, videoId));
    if (!v) throw new NotFoundError(`unknown video ${videoId}`);
    if (!its)
      throw new NotFoundError(
        "You began this video yourself: its own page has its steps.",
      );
    const now = Date.now();
    const rules = await rulesOf(tx, v.channelId, videoId);
    const rows = await tx.select().from(post).where(eq(post.videoId, videoId));
    const open = rows.filter((p) => !p.postedAt);
    const active = open.filter((p) => isActive(p) || p.state === "hand");
    const going = (await goingOf(tx, [videoId])).get(videoId)!;
    const pieces = await allPieces(tx, videoId);
    const platforms: Offer["platforms"] = [];
    const hashes: unknown[] = [];
    const hour = await this.hourOf(tx, videoId, v.channelId, its, open, now);
    const planned = open.some(isActive);
    const isStudio = (platform: Platform) =>
      going.studio.some((p) => p === platform) ||
      going.stopped.some((p) => p.platform === platform);
    for (const platform of ORDER) {
      if (rows.some((p) => p.platform === platform && p.postedAt)) continue;
      const row = open.find((p) => p.platform === platform);
      // The owner left it out in the calendar, or it came after the others: not in this yes.
      if (planned && (row ? row.state === "stopped" : isStudio(platform)))
        continue;
      const stopped = going.stopped.find((s) => s.platform === platform);
      const by = ((): Offer["platforms"][number]["by"] | undefined => {
        if (stopped) return "none";
        // One by hand from before the list decided: no yes to it (FR-PO-12).
        if (!going.platforms.includes(platform)) return undefined;
        if (row?.state === "hand" || going.hand.includes(platform))
          return "hand";
        return going.studio.some((p) => p === platform) ? "studio" : undefined;
      })();
      if (!by) continue;
      const { texts } = piecesIn(pieces, platform);
      const at =
        row &&
        active.includes(row) &&
        row.plannedAt.getTime() !== hour?.getTime()
          ? row.plannedAt
          : null;
      platforms.push({
        platform,
        by,
        account: pieces.accounts.get(platform)?.name ?? null,
        at: at?.toISOString() ?? null,
        texts: Object.entries(texts).map(([field, text]) => ({ field, text })),
        obstacle: stopped?.what ?? null,
      });
      hashes.push([platform, by, seenIn(pieces, platform, at ?? hour)]);
    }

    const film = pieces.final;
    const [pack] = await tx
      .select({ cover: sql<string | null>`${step.output} ->> 'coverAssetId'` })
      .from(step)
      .where(
        and(
          eq(step.videoId, videoId),
          eq(step.kind, "publish_pack"),
          eq(step.status, "approved"),
        ),
      )
      .orderBy(sql`${step.version} desc`)
      .limit(1);
    const [final] = await tx
      .select({
        ms: sql<number | null>`(${step.output} ->> 'durationMs')::real`,
      })
      .from(step)
      .where(
        and(
          eq(step.videoId, videoId),
          eq(step.kind, "final"),
          eq(step.status, "approved"),
        ),
      )
      .orderBy(sql`${step.version} desc`)
      .limit(1);
    const { cover } = pieces;

    const { state, why, tellsAt } = stateOf({
      pieces,
      status: v.status,
      its,
      rules,
      rows,
      open,
      now,
    });
    const [s] = await tx
      .select({ stopped: settings.postingStopped, at: settings.stoppedAt })
      .from(settings);
    const blocked = ((): string | null => {
      if (film && film.broken.length > 0) return brokenBecause(film.broken);
      if (!film?.row) return "The film of this video is not stored any more.";
      if (v.archivedAt) return "Its channel is archived: restore it first.";
      if (s?.at) return "Everything is stopped. Let it go on first.";
      if (s?.stopped) return "All posting is stopped. Switch it on first.";
      if (rules.posting.paused)
        return "This channel is stopped or paused. Let it go on first.";
      if (!platforms.some((p) => p.by !== "none"))
        return "No platform can take this video yet.";
      return null;
    })();
    const cannot = ((): string | null => {
      if (state === "making") return "This video is being made.";
      if (v.status !== "done") return "You left this video out for good.";
      if (state === "posted") return "This video is online already.";
      if (state === "posting" || state === "failed")
        return "It has its turn already: its posts say what is open.";
      return blocked;
    })();
    const next = await nextHour(tx, v.channelId, rules.posting);
    return {
      its,
      v,
      rules,
      open,
      pieces,
      blocked: v.status === "done" ? blocked : cannot,
      offer: {
        videoId,
        channelId: v.channelId,
        title: v.title,
        state,
        why,
        first: { yeses: rules.yeses, of: rules.settings.gentle },
        film: film?.row
          ? { assetId: film.row.id, durationMs: final?.ms ?? null }
          : null,
        coverAssetId: cover?.id ?? pack?.cover ?? null,
        platforms,
        hour: hour?.toISOString() ?? null,
        next: next?.toISOString() ?? null,
        tellsAt,
        repaired: its.repairs > 0,
        cannot,
        seen: hashOf([
          film?.id,
          cover?.id ?? pack?.cover,
          hour?.toISOString() ?? null,
          hashes,
          its.refused,
        ]),
      },
    };
  }

  /**
   * The hour it has. A video without posts, as on a channel with no account, has the
   * one it was made for. After a No it has its old one, if that is still free.
   */
  private async hourOf(
    tx: Tx,
    videoId: string,
    channelId: string,
    its: Begun,
    open: readonly PostRow[],
    now: number,
  ): Promise<Date | null> {
    const planned = open
      .filter((p) => p.state !== "stopped")
      .map((p) => p.plannedAt)
      .sort((a, b) => a.getTime() - b.getTime());
    if (planned[0]) return planned[0];
    const old = open[0]?.plannedAt ?? its.hour;
    if (!old || old.getTime() <= now + (its.noAt ? LEAD_MS : 0)) return null;
    return (await whoHas(tx, { videoId, channelId, at: old })) ? null : old;
  }
}

/** Where it stands, read from its posts and what was said about them. */
function stateOf(l: {
  pieces: Pieces;
  status: string;
  its: Begun;
  rules: RulesOf;
  rows: readonly PostRow[];
  open: readonly PostRow[];
  now: number;
}): {
  state: OneYesState;
  why: YesReason | null;
  tellsAt: string | null;
} {
  const { its, rules, rows, open, now } = l;
  const is = (state: OneYesState, why: YesReason | null = null) => ({
    state,
    why,
    tellsAt: null as string | null,
  });
  if (l.status === "in_progress") return is("making");
  if (l.status !== "done") return is("no");
  if (rows.length > 0 && open.length === 0) return is("posted");
  const studio = open.filter((p) => p.state !== "hand");
  if (
    studio.some(
      (p) =>
        isUnsure(p) ||
        leftOf(p) ||
        (p.state === "sending" && p.plannedAt.getTime() <= now) ||
        (p.state === "stopped" && isExposed(p)),
    )
  )
    return is("posting");
  if (studio.some((p) => p.state === "failed")) return is("failed");
  const active = open.filter((p) => p.state !== "stopped");
  if (active.length === 0 && (its.noAt || open.length > 0)) return is("no");
  if (
    studio.some(
      (p) =>
        p.state === "ask" ||
        (p.state === "planned" &&
          now > lateAfter(p.plannedAt.getTime(), rules.posting.lateHours)),
    )
  )
    return is("late");
  if (active.length === 0) return is("waits", its.waits ?? "changed");
  // Of several, the one that asks the owner most.
  const all: Standing[] = [];
  for (const p of active)
    all.push(
      standOn(
        its,
        rules,
        p.platform,
        seenIn(l.pieces, p.platform, p.plannedAt),
        p.plannedAt,
        now,
      ),
    );
  const waits = all.find((s) => s.is === "waits");
  if (waits?.is === "waits") {
    if (
      active.some((p, i) => all[i]?.is === "waits" && mayStillPublish(p, now))
    )
      return is("posting");
    return is("waits", waits.why);
  }
  const tells = all.find((s) => s.is === "will_tell");
  if (tells?.is === "will_tell")
    return {
      ...is("will_tell"),
      tellsAt: new Date(tells.at).toISOString(),
    };
  return is(all.find((s) => s.is !== "approved")?.is ?? "approved");
}

const sameHour = (asked: string, hour: string | null) =>
  hour !== null && Date.parse(asked) === Date.parse(hour);

/** The film is at its gate again; what was made after it is compared once it is approved. */
async function reopen(tx: Tx, final: StepRow): Promise<void> {
  await tx
    .update(step)
    .set({ status: transition(final.status, { type: "reopen" }).to })
    .where(eq(step.id, final.id));
  await tx
    .update(video)
    .set({ status: "in_progress" })
    .where(eq(video.id, final.videoId));
}

/** After a No, a stop or a change: every open page and message shows something from before it. */
const refusedOnceMore = (
  its: Begun,
  platforms: readonly Platform[] = ORDER,
): Begun["refused"] => ({
  ...its.refused,
  ...Object.fromEntries(platforms.map((p) => [p, (its.refused[p] ?? 0) + 1])),
});

/** The owner stopped these in the calendar or took them off it: what was said about them is over, and only a yes lets them go again. */
export async function forgetYes(
  tx: Tx,
  its: Begun,
  platforms: readonly Platform[],
): Promise<void> {
  const without = (all: Begun["yes"]) => {
    const left = Object.entries(all ?? {}).filter(
      ([p]) => !platforms.some((x) => x === p),
    );
    return left.length > 0 ? Object.fromEntries(left) : null;
  };
  const yes = without(its.yes);
  const told = without(its.told);
  await save(tx, its.videoId!, {
    yes,
    yesAt: yes && its.yesAt,
    told,
    toldAt: told && its.toldAt,
    held: {
      ...its.held,
      ...Object.fromEntries(platforms.map((p) => [p, "changed" as const])),
    },
    refused: refusedOnceMore(its, platforms),
  });
}

/**
 * The same posts at another hour, as the owner said there: what they said yes to,
 * or were told of, is that still. No new yes: nobody asked them about anything else.
 */
export async function carry(
  tx: Tx,
  its: Begun,
  posts: readonly { platform: Platform; is: Standing["is"] }[],
  to: Date,
): Promise<void> {
  const fits = posts.filter(({ is }) => is === "approved" || is === "told");
  if (fits.length === 0) return;
  const yes = { ...its.yes };
  const told = { ...its.told };
  for (const { platform, is } of fits) {
    const seen = await seenOf(tx, its.videoId!, platform, to);
    if (is === "approved") yes[platform] = seen;
    else told[platform] = seen;
  }
  await save(tx, its.videoId!, {
    ...(its.yes && { yes }),
    ...(its.told && { told }),
  });
}

/** "Post it now", said to a message that showed what goes out. */
export async function yesToThese(
  tx: Tx,
  its: Begun,
  platforms: readonly Platform[],
  at: Date,
): Promise<void> {
  const yes: NonNullable<Begun["yes"]> = { ...its.yes };
  for (const platform of platforms)
    yes[platform] = await seenOf(tx, its.videoId!, platform, at);
  await save(tx, its.videoId!, {
    yes,
    yesAt: its.yesAt ?? new Date(),
    noAt: null,
  });
  const [v] = await tx
    .select({ channelId: video.channelId, title: video.title })
    .from(video)
    .where(eq(video.id, its.videoId!));
  await lockAutopilot(tx, v!.channelId);
  await logDecision(tx, {
    kind: "approved",
    channelId: v!.channelId,
    videoId: its.videoId!,
    details: { title: v!.title },
  });
  await recordVideoHistory(tx, its.videoId!, {
    kind: "post_approved",
    actor: "owner",
    data: { platforms: [...platforms], hour: at.toISOString() },
  });
}

/**
 * The owner is asked about these now, in the Inbox and in Telegram: from here on
 * they wait for a yes, whatever is set later. So do those the owner could not be
 * told of in time.
 */
export async function markAsked(
  db: Db,
  videoId: string,
  asked: Partial<Record<Platform, YesReason>>,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [v] = await tx
      .select({ channelId: video.channelId, title: video.title })
      .from(video)
      .where(eq(video.id, videoId))
      .for("update");
    if (v) await lockHours(tx, v.channelId);
    const its = v && (await begunBy(tx, videoId));
    if (!v || !its || its.waits) return;
    const known = new Set(Object.values(its.held));
    await save(tx, videoId, { held: { ...asked, ...its.held } });
    await lockAutopilot(tx, v.channelId);
    for (const why of new Set(Object.values(asked)))
      if (!known.has(why))
        await logWaits(tx, { videoId, ...v, hour: its.hour }, why);
  });
}

/**
 * The message with the Stop arrived in Telegram, and says exactly this: from now on
 * the video goes out at its hour unless the owner stops it. What they post by hand
 * is planned with it. False: the video has changed since, so the message says nothing.
 */
export async function markTold(
  db: Db,
  videoId: string,
  about: { at: Date; seen: Partial<Record<Platform, string>> },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [v] = await tx
      .select({ channelId: video.channelId, title: video.title })
      .from(video)
      .where(eq(video.id, videoId))
      .for("update");
    const its = v && (await begunBy(tx, videoId));
    if (!v || !its) return false;
    await lockHours(tx, v.channelId);
    const rules = await rulesOf(tx, v.channelId, videoId);
    const rows = await tx.select().from(post).where(eq(post.videoId, videoId));
    const now = Date.now();
    const pieces = await allPieces(tx, videoId);
    const told: NonNullable<Begun["told"]> = { ...its.told };
    for (const [platform, asked] of Object.entries(about.seen)) {
      const row = rows.find((p) => p.platform === platform);
      if (!row || row.plannedAt.getTime() !== about.at.getTime()) return false;
      const seen = seenIn(pieces, row.platform, row.plannedAt);
      if (
        askedOf(its, row.platform, seen) !== asked ||
        standOn(its, rules, row.platform, seen, row.plannedAt, now).is !==
          "will_tell"
      )
        return false;
      told[row.platform] = seen;
    }
    const { hand } = (await goingOf(tx, [videoId])).get(videoId)!;
    const byHand = hand.filter((p) => !rows.some((r) => r.platform === p));
    await putAt(tx, {
      videoId,
      channelId: v.channelId,
      at: about.at,
      studio: [],
      hand: byHand,
    });
    for (const p of byHand) told[p] = seenIn(pieces, p, about.at);
    await save(tx, videoId, { told, toldAt: new Date() });
    await lockAutopilot(tx, v.channelId);
    await logDecision(tx, {
      kind: "told",
      channelId: v.channelId,
      videoId,
      hour: about.at,
      details: { title: v.title, goesOut: about.at.toISOString() },
    });
    return true;
  });
}
