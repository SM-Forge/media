import {
  autopilotSettings,
  type Platform,
  type PostOfAutopilot,
} from "@media/schema";
import {
  and,
  count,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  notInArray,
  sql,
} from "drizzle-orm";
import type { Db } from "../db/client.js";
import { autopilotStart, channelPosting, post, video } from "../db/schema.js";
import { isQuiet, standingOf, type Standing } from "../domain/one-yes.js";
import type { Tx } from "../pipeline/steps.js";
import { allPieces, hashOf, seenIn } from "../posting/outgoing.js";
import { postingOf, settingsIn } from "../posting/planning.js";
import { autopilots, stateIn } from "./settings.js";

// Whether the posts of a video the Autopilot began may go out (ADR-M27). It is
// read anew each time, by whoever posts, shows or tells: nothing has to notice
// that a text or an hour changed.

export type Begun = typeof autopilotStart.$inferSelect;

/** Its row; undefined: the owner began the video, and nothing here is about it. */
export async function begunBy(
  db: Db | Tx,
  videoId: string,
): Promise<Begun | undefined> {
  const [its] = await db
    .select()
    .from(autopilotStart)
    .where(eq(autopilotStart.videoId, videoId));
  return its;
}

/**
 * What decides for a channel. `yeses`: its videos of the Autopilot that the owner
 * said yes to, in any mode, without this one. A video is one of the first as long
 * as there are fewer than `gentle`: one that got a No, or was only made, is none.
 */
export async function rulesOf(db: Db | Tx, channelId: string, videoId: string) {
  const posting = settingsIn(await postingOf(db), channelId);
  const state = stateIn(await autopilots(db), channelId);
  const settings = autopilotSettings(state);
  const [n] = await db
    .select({ yeses: count() })
    .from(autopilotStart)
    .where(
      and(
        eq(autopilotStart.channelId, channelId),
        isNotNull(autopilotStart.yesAt),
        or(isNull(autopilotStart.videoId), ne(autopilotStart.videoId, videoId)),
      ),
    );
  const { yeses } = n!;
  return {
    posting,
    on: state.on,
    settings,
    yeses,
    first: yeses < settings.gentle,
  };
}
export type RulesOf = Awaited<ReturnType<typeof rulesOf>>;

export type PostStanding = Standing & {
  seen: string;
  /** `seen`, and what the owner refused before: a message asks for exactly this. */
  asked: string;
  /** It waits, and the owner was asked: no setting takes that back. */
  held: boolean;
  /** Night on the channel's clock: nothing about it is sent now but an alarm. */
  quiet: boolean;
};

/** Of each post, by platform. Undefined: the video was made by hand. */
export async function standingsOf(
  db: Db | Tx,
  videoId: string,
  posts: readonly { platform: Platform; plannedAt: Date }[],
  now: number,
): Promise<ReadonlyMap<Platform, PostStanding> | undefined> {
  const its = await begunBy(db, videoId);
  if (!its) return undefined;
  const [v] = await db
    .select({ channelId: video.channelId })
    .from(video)
    .where(eq(video.id, videoId));
  const rules = await rulesOf(db, v!.channelId, videoId);
  const { quiet: keeps } = rules.settings;
  const quiet = keeps && isQuiet(rules.posting.timeZone, now);
  const pieces = await allPieces(db, videoId);
  const all = new Map<Platform, PostStanding>();
  for (const p of posts) {
    const seen = seenIn(pieces, p.platform, p.plannedAt);
    all.set(p.platform, {
      seen,
      asked: askedOf(its, p.platform, seen),
      held: (its.waits ?? its.held[p.platform]) !== undefined,
      quiet,
      ...standOn(its, rules, p.platform, seen, p.plannedAt, now),
    });
  }
  return all;
}

/** Of many posts at once, by video. A video made by hand is not in it, and costs nothing. */
export async function standingsIn(
  db: Db | Tx,
  posts: readonly { videoId: string; platform: Platform; plannedAt: Date }[],
  now: number,
): Promise<ReadonlyMap<string, ReadonlyMap<Platform, PostStanding>>> {
  const ids = [...new Set(posts.map((p) => p.videoId))];
  const found = new Map<string, ReadonlyMap<Platform, PostStanding>>();
  if (ids.length === 0) return found;
  const begun = await db
    .select({ id: autopilotStart.videoId })
    .from(autopilotStart)
    .where(inArray(autopilotStart.videoId, ids));
  for (const { id } of begun) {
    const its = posts.filter((p) => p.videoId === id);
    found.set(id!, (await standingsOf(db, id!, its, now))!);
  }
  return found;
}

/** An answer to what was asked before the owner's last No, stop or change does not fit it. */
export const askedOf = (its: Begun, platform: Platform, seen: string): string =>
  hashOf([seen, its.refused[platform] ?? 0]);

export function standOn(
  its: Begun,
  { on, settings, posting, first }: RulesOf,
  platform: Platform,
  seen: string,
  hour: Date,
  now: number,
): Standing {
  const about = (what: Begun["yes"]) =>
    what?.[platform] ? (what[platform] === seen ? "fits" : "other") : null;
  return standingOf(
    {
      on,
      before: its.sensitive ? "yes" : settings.before,
      quiet: settings.quiet,
      posting,
      first,
      waits: its.held[platform] ?? its.waits,
      yes: about(its.yes),
      told: about(its.told),
      hour: hour.getTime(),
    },
    now,
  );
}

/** What a post waits for, in the words of the posting settings. */
export const asPost = (s: Standing): PostOfAutopilot =>
  ({
    approved: { before: "yes" as const, why: null },
    will_tell: { before: "stop" as const, why: null },
    told: { before: "stop" as const, why: null },
    free: { before: "nothing" as const, why: null },
    waits: {
      before: "yes" as const,
      why: s.is === "waits" ? s.why : null,
    },
  })[s.is];

/** Whether it may go out at its hour: not before the owner was really told. */
export const mayGoOut = (s: Standing): boolean =>
  s.is === "approved" || s.is === "told" || s.is === "free";

/**
 * A post and the rules of its channel as they count for it: the standing takes the
 * place of `before` and of the yes. Without one, both are as they were.
 */
export function under<
  R extends { approvedAt: Date | null; plannedAt: Date },
  S extends { before: string },
>(row: R, rules: S, s: Standing | undefined) {
  if (!s) return { row, rules };
  return {
    row: {
      ...row,
      approvedAt:
        s.is === "approved" ? (row.approvedAt ?? row.plannedAt) : null,
    },
    rules: { ...rules, before: asPost(s).before },
  };
}

/** Under the channel hours lock, before replacing the rules. A GET can have
 * shown any of these questions since the last message run. */
export async function holdWaiting(tx: Tx, channelId: string) {
  // Planning creates this row before a post exists. Switching on a new
  // channel must not create posting settings of its own.
  const [hours] = await tx
    .select({ id: channelPosting.channelId })
    .from(channelPosting)
    .where(eq(channelPosting.channelId, channelId))
    .for("update");
  if (!hours) return;
  const rows = await tx
    .select({
      videoId: post.videoId,
      platform: post.platform,
      plannedAt: post.plannedAt,
    })
    .from(post)
    .innerJoin(autopilotStart, eq(post.videoId, autopilotStart.videoId))
    .where(
      and(
        eq(autopilotStart.channelId, channelId),
        isNull(autopilotStart.waits),
        isNull(post.postedAt),
        notInArray(post.state, ["stopped", "hand"]),
      ),
    );
  for (const [id, byPlatform] of await standingsIn(tx, rows, Date.now())) {
    const held: Begun["held"] = {};
    for (const [platform, s] of byPlatform)
      if (!s.held && s.is === "waits") held[platform] = s.why;
    if (Object.keys(held).length)
      await tx
        .update(autopilotStart)
        .set({
          held: sql`${JSON.stringify(held)}::jsonb || ${autopilotStart.held}`,
        })
        .where(eq(autopilotStart.videoId, id));
  }
}
