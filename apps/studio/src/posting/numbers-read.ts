import {
  DEFAULT_POSTING,
  FIRST_COMPARISON,
  middle,
  PostingPlatform,
  timesOf,
  type ChannelNumbers,
  type Compared,
  type NumbersProblem,
  type PostNumbers,
  type VideoNumbers,
} from "@media/schema";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  isNotNull,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { Db } from "../db/client.js";
import {
  account,
  accountFollowers,
  channel,
  channelPosting,
  post,
  postNumbers,
  postNumbersDay,
  video,
} from "../db/schema.js";
import {
  AGES,
  compare,
  hoursOf,
  lastDays,
  NEAR_MS,
  viewsPerDay,
  type Reading,
} from "../domain/statistics.js";
import { NotFoundError } from "../errors.js";
import { countsIn, numbersIn, SOURCE } from "./numbers.js";

// The stored numbers, for the pages (PRD FR-ST-1). No platform is asked.

/** Today and the 28 days before. */
const FOLLOWER_DAYS = 28;
/** The whole days of the views per day. */
const VIEW_DAYS = 28;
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
    .where(
      and(
        which,
        isNotNull(post.postedAt),
        or(
          ne(post.platform, "tiktok"),
          isNotNull(account.platform),
          isNotNull(postNumbers.readAt),
        ),
      ),
    )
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

/**
 * The posts that can be compared: those of the account that is connected now,
 * or, without one, of the account that was read last. Another account has
 * other viewers.
 */
function comparable(rows: readonly Row[], platform: PostingPlatform): Row[] {
  const its = rows.filter((r) => r.platform === platform && r.known?.readAt);
  const account = its[0]?.externalId ?? its[0]?.known!.externalId;
  return its.filter((r) => r.known!.externalId === account);
}

/** The readings of a channel that `which` asks for, by post, oldest first. */
async function readingsOf(
  db: Db,
  channelId: string,
  which: SQL,
  /** One more table, for each post. */
  beside: SQL = sql`(select 1) nothing`,
) {
  const rows = await db
    .select({
      videoId: postNumbersDay.videoId,
      platform: postNumbersDay.platform,
      // As a number: making thousands of dates costs more than the query.
      at: sql<number>`(extract(epoch from ${postNumbersDay.at}) * 1000)::float8`,
      views: postNumbersDay.views,
    })
    .from(post)
    .innerJoin(video, eq(video.id, post.videoId))
    .crossJoin(beside)
    .innerJoin(
      postNumbersDay,
      and(
        eq(postNumbersDay.videoId, post.videoId),
        eq(postNumbersDay.platform, sql`${post.platform}`),
      ),
    )
    .where(
      and(
        eq(video.channelId, channelId),
        // Marked as posted anew: what was read before is not of now.
        gt(postNumbersDay.at, post.postedAt),
        isNotNull(postNumbersDay.views),
        which,
      ),
    )
    .orderBy(asc(postNumbersDay.at));
  const found = new Map<string, Reading[]>();
  for (const { videoId, platform, at, views } of rows) {
    const key = `${videoId} ${platform}`;
    const its = found.get(key) ?? [];
    if (its.length === 0) found.set(key, its);
    its.push({ at, views: views! });
  }
  return (row: Row) => ({
    postedAt: row.postedAt!.getTime(),
    readings: found.get(`${row.videoId} ${row.platform}`) ?? [],
  });
}

/** Every post of a channel beside the others of its platform. */
async function comparisons(db: Db, channelId: string, rows: readonly Row[]) {
  const age = sql`extract(epoch from ${postNumbersDay.at} - ${post.postedAt})`;
  const near = NEAR_MS / 1000;
  const readings = await readingsOf(
    db,
    channelId,
    sql`(${sql.join(
      AGES.map(
        (days) =>
          sql`${age} between ${days * 86_400 - near} and ${days * 86_400 + near}`,
      ),
      sql` or `,
    )})`,
  );
  const compared = new Map<Row, Compared>();
  const platforms = Object.fromEntries(
    PostingPlatform.options.map((platform) => {
      const its = comparable(rows, platform);
      const found = compare(its.map(readings));
      found.compared.forEach((c, i) => c && compared.set(its[i]!, c));
      const after3s = its.flatMap((r) => r.known!.after3s ?? []);
      return [
        platform,
        {
          measured: found.measured,
          usualAfter3s:
            after3s.length >= FIRST_COMPARISON ? middle(after3s)! : null,
        },
      ];
    }),
  ) as Record<
    PostingPlatform,
    { measured: number; usualAfter3s: number | null }
  >;
  return { of: (row: Row) => compared.get(row) ?? null, platforms };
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
  const [its] = await db
    .select({ channelId: video.channelId })
    .from(video)
    .where(eq(video.id, videoId));
  if (!its) throw new NotFoundError(`unknown video ${videoId}`);
  const all = await postsOf(db, eq(video.channelId, its.channelId));
  const rows = all.filter((r) => r.videoId === videoId);
  const { of, platforms } = await comparisons(db, its.channelId, all);
  const days = await db
    .select()
    .from(postNumbersDay)
    .where(eq(postNumbersDay.videoId, videoId))
    .orderBy(asc(postNumbersDay.at));
  return rows.map((row) => ({
    ...readingOf(row),
    compared: of(row),
    ...platforms[row.platform as PostingPlatform],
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
  const { of, platforms } = await comparisons(db, channelId, rows);
  const [posting = DEFAULT_POSTING] = await db
    .select({ hours: channelPosting.hours, timeZone: channelPosting.timeZone })
    .from(channelPosting)
    .where(eq(channelPosting.channelId, channelId));
  const { days, edges } = lastDays(posting.timeZone, Date.now(), VIEW_DAYS);
  // From the last reading before the first of these days on: looked up once for each post.
  const start = new Date(edges[0]!).toISOString();
  const recent = await readingsOf(
    db,
    channelId,
    sql`${postNumbersDay.day} >= since.day`,
    // By the key, from its end: no other reading of the post is looked at.
    sql`lateral (
      select coalesce((
        select b.day from post_numbers_day b
        where b.video_id = ${post.videoId} and b.platform = ${post.platform}
          and b.day <= ${start.slice(0, 10)}::date and b.at <= ${start}::timestamptz
          and b.views is not null
        order by b.day desc limit 1
      ), '-infinity'::date) as day
    ) since`,
  );
  const views: ChannelNumbers["views"] = {};
  for (const platform of PostingPlatform.options) {
    const its = comparable(rows, platform).map(recent);
    if (its.some((p) => p.readings.length > 0))
      views[platform] = viewsPerDay(its, edges);
  }
  const posts = new Map<string, Row[]>();
  for (const row of rows)
    posts.set(row.videoId, [...(posts.get(row.videoId) ?? []), row]);
  const videos = [...posts.values()].flatMap((its) => {
    const times = timesOf(its.map((p) => ({ compared: of(p) })));
    const postedAt = Math.min(...its.map((p) => p.postedAt!.getTime()));
    return times === undefined ? [] : [{ postedAt, times }];
  });
  return {
    timeZone: posting.timeZone,
    days,
    views,
    measured: Math.max(...Object.values(platforms).map((p) => p.measured)),
    hours: hoursOf(posting, videos),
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
        compared: of(row),
        videoId: row.videoId,
        title: row.title,
        plannedAt: row.plannedAt.toISOString(),
        numbers: numbers && countsIn(numbers),
      };
    }),
  };
}
