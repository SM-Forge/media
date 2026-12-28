import type {
  ChannelNumbers,
  NumbersProblem,
  PostingPlatform,
  PostNumbers,
  VideoNumbers,
} from "@media/schema";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  isNotNull,
  ne,
  sql,
  type SQL,
} from "drizzle-orm";
import type { Db } from "../db/client.js";
import {
  account,
  accountFollowers,
  channel,
  post,
  postNumbers,
  postNumbersDay,
  video,
} from "../db/schema.js";
import { NotFoundError } from "../errors.js";
import { countsIn, numbersIn, SOURCE } from "./numbers.js";

// The stored numbers, for the pages (PRD FR-ST-1). No platform is asked.

/** Today and the 28 days before. */
const FOLLOWER_DAYS = 28;
const DAY = 24 * 60 * 60_000;

/** The posts that are out, newest first, with what is known of each. */
const postsOf = (db: Db, which: SQL) =>
  db
    .select({
      videoId: post.videoId,
      title: video.title,
      platform: post.platform,
      plannedAt: post.plannedAt,
      postedAt: post.postedAt,
      source: SOURCE,
      state: account.state,
      externalId: account.externalId,
      known: postNumbers,
    })
    .from(post)
    .innerJoin(video, eq(video.id, post.videoId))
    .leftJoin(
      account,
      and(
        eq(account.channelId, video.channelId),
        eq(account.platform, sql`${post.platform}`),
      ),
    )
    .leftJoin(
      postNumbers,
      and(
        eq(postNumbers.videoId, post.videoId),
        eq(postNumbers.platform, sql`${post.platform}`),
        // Of the post it is now, not of one the owner has corrected.
        eq(postNumbers.source, SOURCE),
      ),
    )
    .where(and(which, isNotNull(post.postedAt), ne(post.platform, "tiktok")))
    .orderBy(desc(post.postedAt), asc(post.videoId), asc(post.platform));
type Row = Awaited<ReturnType<typeof postsOf>>[number];

function problemOf({
  source,
  state,
  externalId,
  known,
}: Row): NumbersProblem | null {
  if (source === null) return "no_link";
  if (state === null) return "off";
  if (state === "sign_in") return "sign_in";
  if (state === "refused") return "account_refused";
  if (known?.readAt && known.externalId !== externalId) return "other_account";
  return known?.problem ?? null;
}

const readingOf = (row: Row) => ({
  platform: row.platform as PostingPlatform,
  postedAt: row.postedAt!.toISOString(),
  readAt: row.known?.readAt?.toISOString() ?? null,
  older: row.known?.older ?? {},
  problem: problemOf(row),
});
const known = (row: Row): PostNumbers | null =>
  row.known?.readAt ? numbersIn(row.known) : null;

export async function numbersOfVideo(
  db: Db,
  videoId: string,
): Promise<VideoNumbers> {
  if ((await db.$count(video, eq(video.id, videoId))) === 0)
    throw new NotFoundError(`unknown video ${videoId}`);
  const rows = await postsOf(db, eq(post.videoId, videoId));
  const days = await db
    .select()
    .from(postNumbersDay)
    .where(eq(postNumbersDay.videoId, videoId))
    .orderBy(asc(postNumbersDay.at));
  return rows.map((row) => ({
    ...readingOf(row),
    numbers: known(row),
    days: days
      .filter((d) => row.known?.readAt && d.platform === row.platform)
      .map((d) => ({ at: d.at.toISOString(), ...countsIn(d) })),
  }));
}

export async function numbersOfChannel(
  db: Db,
  channelId: string,
): Promise<ChannelNumbers> {
  if ((await db.$count(channel, eq(channel.id, channelId))) === 0)
    throw new NotFoundError(`unknown channel ${channelId}`);
  const rows = await postsOf(db, eq(video.channelId, channelId));
  const accounts = await db
    .select({
      platform: account.platform,
      state: account.state,
      externalId: account.externalId,
    })
    .from(account)
    .where(eq(account.channelId, channelId))
    .orderBy(asc(account.platform));
  const followers = await db
    .select()
    .from(accountFollowers)
    .where(
      and(
        eq(accountFollowers.channelId, channelId),
        gte(
          accountFollowers.day,
          new Date(Date.now() - FOLLOWER_DAYS * DAY).toISOString().slice(0, 10),
        ),
      ),
    )
    .orderBy(asc(accountFollowers.day));
  return {
    accounts: accounts.map(({ externalId, ...a }) => ({
      ...a,
      followers: followers
        .filter((f) => f.platform === a.platform && f.externalId === externalId)
        .map((f) => ({ at: f.at.toISOString(), followers: f.followers })),
    })),
    posts: rows.map((row) => {
      const numbers = known(row);
      return {
        ...readingOf(row),
        videoId: row.videoId,
        title: row.title,
        plannedAt: row.plannedAt.toISOString(),
        numbers: numbers && countsIn(numbers),
      };
    }),
  };
}
