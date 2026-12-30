import { NEAR_MS } from "./platform.js";
import {
  DEFAULT_POSTING,
  LEAD_MS,
  PLAN_DAYS,
  postTexts,
  Posts,
  type Platform,
  type PostingPlatform,
  type PostingSettings,
  type PostState,
  type PostStoryLine,
  type PostText,
} from "@media/schema";
import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  lt,
  ne,
  notInArray,
  sql,
} from "drizzle-orm";
import { z } from "zod";
import { recordEvent } from "../activity/events.js";
import type { Db } from "../db/client.js";
import {
  account,
  autopilotStart,
  channel,
  channelPosting,
  post,
  step,
  video,
} from "../db/schema.js";
import { hoursBetween, whatGoes, type Going } from "../domain/posting.js";
import type { Tx } from "../pipeline/steps.js";

// Which hour a video takes (PRD FR-PO-3). Whoever gives one, or frees one to
// give it again, holds the channel's row of `channel_posting`: `lockHours`.
// The order is video, then this row, then posts. The index `post_hour_once`
// is there should a way be found that forgets it.

/** Not the whole pack: it refuses a text too long, which is to be told here. */
const Texts = z.object({ posts: Posts, hashtags: z.array(z.string()) });

const DAY = 24 * 60 * 60_000;

/** The states of a post the Studio still sends, or is sending. */
export const PLANNED_STATES: PostState[] = ["planned", "handed", "sending"];

/** The platform may have it and may show it: it is not known, or not taken back yet. */
export const isExposed = (
  p: Pick<typeof post.$inferSelect, "remote" | "doing">,
) =>
  p.remote === "scheduled" || p.doing === "publish" || p.doing === "schedule";
/** An early upload may go public before the platform can withdraw it. */
export const mayStillPublish = (
  p: Pick<
    typeof post.$inferSelect,
    "remote" | "remoteAt" | "doing" | "stuckAt"
  >,
  now: number,
) =>
  isExposed(p) &&
  (p.doing === "publish" ||
    !!p.stuckAt ||
    (p.remoteAt !== null && p.remoteAt.getTime() < now + NEAR_MS));
/** Only a look at the platform can say whether it is online. */
export const isUnsure = (
  p: Pick<typeof post.$inferSelect, "problem" | "doing">,
) => p.doing === "publish" || p.problem === "unsure";

/** The hours a platform can have of a post whose last change was not confirmed. */
const HOURS: readonly PostStoryLine["what"][] = [
  "planned",
  "moved",
  "resumed",
  "handed",
  "changed",
];
/**
 * When the platform puts it online by itself; null: it never does. Where a
 * change of its hour got no answer, the latest one it was ever told.
 */
export function hourThere(
  p: Pick<
    typeof post.$inferSelect,
    "remote" | "doing" | "remoteAt" | "plannedAt" | "story"
  >,
): Date | null {
  if (p.remote !== "scheduled" && p.doing !== "schedule") return null;
  if (p.remoteAt && p.doing !== "schedule") return p.remoteAt;
  return new Date(
    Math.max(
      p.plannedAt.getTime(),
      p.remoteAt?.getTime() ?? 0,
      ...p.story.flatMap(({ what, hour }) =>
        hour && HOURS.includes(what) ? [Date.parse(hour)] : [],
      ),
    ),
  );
}

/**
 * It may be, or come, online, and the Studio has lost its way to it. With `at`
 * its account was disconnected while the platform had it with that hour: the
 * row keeps `remote_at` and nothing else of it.
 */
export function leftOf(
  p: Pick<
    typeof post.$inferSelect,
    "remote" | "doing" | "problem" | "remoteAt" | "story"
  >,
): { at: Date | null; link: string | null } | null {
  if (p.remote || p.doing || p.problem !== "unsure") return null;
  const last = p.story.findLast((l) =>
    ["sent", "left_there", "taken_back", "not_there"].includes(l.what),
  );
  return {
    at: p.remoteAt,
    link: (last?.what === "left_there" && last.link) || null,
  };
}

export const storyLine = (
  what: PostStoryLine["what"],
  hour?: Date,
): PostStoryLine => ({
  at: new Date().toISOString(),
  what,
  ...(hour && { hour: hour.toISOString() }),
});

/** Until the transaction ends, only it gives the channel's hours. */
export async function lockHours(
  tx: Tx,
  channelId: string,
): Promise<typeof channelPosting.$inferSelect> {
  await tx.insert(channelPosting).values({ channelId }).onConflictDoNothing();
  const [row] = await tx
    .select()
    .from(channelPosting)
    .where(eq(channelPosting.channelId, channelId))
    .for("update");
  return row!;
}

export async function postingOf(
  db: Db | Tx,
): Promise<ReadonlyMap<string, PostingSettings>> {
  const rows = await db.select().from(channelPosting);
  return new Map(rows.map(({ channelId, ...s }) => [channelId, s]));
}
export const settingsIn = (
  all: ReadonlyMap<string, PostingSettings>,
  channelId: string,
): PostingSettings => all.get(channelId) ?? DEFAULT_POSTING;

/**
 * The channel's hours in a time that no video has. One planned by hand has its
 * hour too; a stopped one gave it back.
 */
export async function freeHours(
  db: Db | Tx,
  channelId: string,
  settings: Pick<PostingSettings, "hours" | "timeZone">,
  from = Date.now() + LEAD_MS,
  to = Date.now() + PLAN_DAYS * DAY,
): Promise<Date[]> {
  const hours = hoursBetween(settings, from, to);
  if (hours.length === 0) return [];
  const taken = await db
    .selectDistinct({ at: post.plannedAt })
    .from(post)
    .innerJoin(video, eq(video.id, post.videoId))
    .where(
      and(
        eq(video.channelId, channelId),
        ne(post.state, "stopped"),
        gte(post.plannedAt, new Date(from)),
        lt(post.plannedAt, new Date(to)),
      ),
    );
  // One that the Autopilot still makes for an hour (#401); the owner can take it by hand.
  const kept = await db
    .select({ at: autopilotStart.hour })
    .from(autopilotStart)
    .innerJoin(video, eq(video.id, autopilotStart.videoId))
    .where(
      and(
        eq(video.channelId, channelId),
        eq(video.status, "in_progress"),
        gte(autopilotStart.hour, new Date(from)),
        lt(autopilotStart.hour, new Date(to)),
      ),
    );
  const gone = new Set([...taken, ...kept].map((t) => t.at!.getTime()));
  return hours.filter((h) => !gone.has(h)).map((h) => new Date(h));
}

/** The title of another video that the Studio posts at this very hour. */
export async function whoHas(
  tx: Tx,
  { videoId, channelId, at }: { videoId: string; channelId: string; at: Date },
): Promise<string | undefined> {
  const [other] = await tx
    .select({ title: video.title })
    .from(post)
    .innerJoin(video, eq(video.id, post.videoId))
    .where(
      and(
        eq(video.channelId, channelId),
        ne(video.id, videoId),
        eq(post.plannedAt, at),
        inArray(post.state, PLANNED_STATES),
      ),
    )
    .limit(1);
  return other?.title;
}

/** With the channel's list, for what is planned already. */
export type GoingOf = Going & { platforms: readonly Platform[] };

/**
 * Where each video goes, and what is in the way. The texts are those of its
 * newest pack that has any: one that is made again keeps them meanwhile.
 */
export async function goingOf(
  db: Db | Tx,
  videoIds: string[],
): Promise<ReadonlyMap<string, GoingOf>> {
  if (videoIds.length === 0) return new Map();
  const videos = await db
    .select({
      id: video.id,
      channelId: video.channelId,
      platforms: channel.platforms,
    })
    .from(video)
    .innerJoin(channel, eq(channel.id, video.channelId))
    .where(inArray(video.id, videoIds));
  const accounts = await db
    .select({
      channelId: account.channelId,
      platform: account.platform,
      state: account.state,
    })
    .from(account)
    .where(
      inArray(account.channelId, [...new Set(videos.map((v) => v.channelId))]),
    );
  // Connecting an account later never transfers an existing hand post.
  const byHand = await db
    .select({ videoId: post.videoId, platform: post.platform })
    .from(post)
    .where(and(inArray(post.videoId, videoIds), eq(post.state, "hand")));
  const made = accounts.length
    ? await db
        .selectDistinctOn([step.videoId, step.kind], {
          videoId: step.videoId,
          kind: step.kind,
          output: step.output,
        })
        .from(step)
        .where(
          and(
            inArray(step.videoId, videoIds),
            inArray(step.kind, ["final", "publish_pack"]),
            isNotNull(step.output),
            notInArray(step.status, ["failed"]),
          ),
        )
        .orderBy(asc(step.videoId), asc(step.kind), sql`${step.version} desc`)
    : [];
  const outputs = new Map(
    made.map((s) => [`${s.videoId}/${s.kind}`, s.output]),
  );
  return new Map(
    videos.map((v) => {
      const pack = Texts.safeParse(outputs.get(`${v.id}/publish_pack`)).data;
      const film = outputs.get(`${v.id}/final`) as
        { durationMs?: unknown; broken?: unknown[] } | undefined;
      const texts: PostText[] = pack
        ? postTexts(pack.posts, pack.hashtags)
        : [];
      return [
        v.id,
        {
          platforms: v.platforms,
          ...whatGoes({
            byHand: byHand
              .filter((p) => p.videoId === v.id)
              .map((p) => p.platform),
            platforms: v.platforms,
            accounts: new Map(
              accounts
                .filter((a) => a.channelId === v.channelId)
                .map((a) => [a.platform as Platform, a.state]),
            ),
            durationMs:
              typeof film?.durationMs === "number" ? film.durationMs : null,
            broken: (film?.broken?.length ?? 0) > 0,
            texts,
          }),
        },
      ];
    }),
  );
}

/** The rows of posts at an hour, new or moved there. */
export async function putAt(
  tx: Tx,
  {
    videoId,
    channelId,
    at,
    studio,
    hand,
    what = "moved",
  }: {
    videoId: string;
    channelId: string;
    at: Date;
    /** What the story of one that was there already says. */
    what?: "moved" | "resumed";
    studio: readonly PostingPlatform[];
    hand: readonly Platform[];
  },
): Promise<void> {
  // A time already past is no news: the owner has just chosen it.
  const said = sql`CASE WHEN ${at.toISOString()}::timestamptz <= now() THEN now() END`;
  const when = { plannedAt: at, noticedAt: said, remindedAt: said };
  const line = JSON.stringify([storyLine(what, at)]);
  const states = [
    { platforms: hand, state: "hand" as const, channelId: null },
    { platforms: studio, state: "planned" as const, channelId },
  ];
  for (const { platforms, ...how } of states)
    if (platforms.length > 0)
      await tx
        .insert(post)
        .values(
          platforms.map((platform) => ({
            videoId,
            platform,
            ...when,
            ...how,
            story: [storyLine("planned", at)],
          })),
        )
        .onConflictDoUpdate({
          target: [post.videoId, post.platform],
          set: {
            ...when,
            ...how,
            // What a platform publishes by itself is there until it has the new hour.
            ...(how.state === "planned" && {
              state: sql`case when ${post.remote} = 'scheduled' then 'handed' else 'planned' end`,
            }),
            retryAt: null,
            problem: null,
            tries: 0,
            story: sql`${post.story} || ${line}::jsonb`,
          },
        });
}

/**
 * A video has just been finished: it takes the next free hour of its channel
 * (FR-PO-3), in the transaction that finishes it. Not for a channel without an
 * account: there the owner plans. No hour, or nothing that can go out: it
 * waits in the calendar, which says why.
 */
export async function planFinished(
  tx: Tx,
  v: { id: string; channelId: string },
): Promise<void> {
  const [c] = await tx
    .select({
      archivedAt: channel.archivedAt,
      sample: channel.sample,
    })
    .from(channel)
    .where(eq(channel.id, v.channelId));
  if (!c || c.archivedAt || c.sample) return;
  if (!(await tx.$count(account, eq(account.channelId, v.channelId)))) return;
  const settings = await lockHours(tx, v.channelId);
  const { studio, hand } = (await goingOf(tx, [v.id])).get(v.id)!;
  if (studio.length === 0) return;
  const [at] = await freeHours(tx, v.channelId, settings);
  if (!at) return;
  await putAt(tx, {
    videoId: v.id,
    channelId: v.channelId,
    at,
    studio,
    hand,
  });
  await recordEvent(tx, {
    type: "post_planned",
    actor: "system",
    videoId: v.id,
    data: { platforms: [...studio, ...hand], plannedAt: at.toISOString() },
  });
}
