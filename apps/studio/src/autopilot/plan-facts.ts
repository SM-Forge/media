import {
  autopilotSettings,
  changeAutopilot,
  DEFAULT_POSTING,
  type AutopilotChange,
  type PostingHours,
  type TrendScanStatus,
} from "@media/schema";
import { and, eq, gte, inArray, isNull, max, or, sql } from "drizzle-orm";
import type { Budget } from "../ai-limits/decision.js";
import type { Db } from "../db/client.js";
import {
  account,
  autopilotChannel,
  autopilotDecision,
  autopilotStart,
  channel,
  channelDiscovery,
  channelPosting,
  post,
  settings,
  trendScan,
  video,
} from "../db/schema.js";
import { dayIn } from "../domain/autopilot.js";
import { hoursBetween, instantOf, wallClock } from "../domain/posting.js";
import { NotFoundError } from "../errors.js";
import type { Tx } from "../pipeline/steps.js";
import {
  DAY,
  plan,
  wantsTopics,
  type ChannelFacts,
  type Capacity,
} from "./plan.js";
import { decides } from "./owner-hours.js";
import { searchesOf } from "./searches.js";
import { select } from "./selection.js";
import { stateOf, autopilotForAll } from "./settings.js";
import { ownerZone } from "./start.js";
import { topicFacts } from "./topics.js";

const HOUR = 3600000;
/** Longer than any week that still counts, on any clock. */
const RECENT = 15 * DAY;

type Start = Pick<
  typeof autopilotStart.$inferSelect,
  "channelId" | "startedAt" | "hour" | "videoId" | "noAt" | "ended"
>;

/** Those begun of late and those for an hour ahead, of all channels. */
const startsSince = (db: Db | Tx, since: Date): Promise<Start[]> =>
  db
    .select({
      channelId: autopilotStart.channelId,
      startedAt: autopilotStart.startedAt,
      hour: autopilotStart.hour,
      videoId: autopilotStart.videoId,
      noAt: autopilotStart.noAt,
      ended: autopilotStart.ended,
    })
    .from(autopilotStart)
    .where(
      or(gte(autopilotStart.startedAt, since), gte(autopilotStart.hour, since)),
    );

/** Of the owner's day, over all channels, and what the AIs have not reported yet. */
export async function capacity(
  db: Db | Tx,
  budget: Budget,
  now: number,
  known?: readonly Start[],
): Promise<Capacity> {
  const { dailyMax, weekShare } = await autopilotForAll(db);
  const zone = await ownerZone(db);
  const day = dayIn(zone, new Date(now));
  const near = (known ?? (await startsSince(db, new Date(now - 2 * DAY))))
    .map((s) => s.startedAt)
    .filter((at) => Math.abs(+at - now) < 2 * DAY);
  return {
    budget: { ...budget, weekShare },
    now,
    zone,
    remaining: dailyMax - near.filter((at) => dayIn(zone, at) === day).length,
    recent: near.map(Number).filter((at) => at >= now - DAY),
  };
}

export interface Draft {
  change?: AutopilotChange | undefined;
  posting?: PostingHours | undefined;
}

/** Until when an hour can be whose video has to begin now; the whole week is seven days on the clock there. */
function reach({ settings, posting, whole }: ChannelFacts, now: number) {
  const zone = posting.timeZone;
  const week = instantOf(zone, wallClock(zone, now) + 7 * DAY);
  if (
    whole ||
    typeof settings.make === "object" ||
    settings.make === "now" ||
    settings.reserve > 0
  )
    return week;
  // From 20:00 the evening before; or the message, moved out of the night, and the work before it.
  return Math.min(week, now + Math.max(30, posting.noticeHours + 14) * HOUR);
}

const inUse = and(
  eq(channel.sample, false),
  isNull(channel.archivedAt),
  isNull(channel.deletingAt),
);

export interface Read {
  /** Its topics are not read yet. */
  facts: ChannelFacts;
  plannedThrough: Date | null;
  pending: Record<string, string>;
  /** Something is over since the last look, or it was never looked at. */
  over: boolean;
}

interface Which {
  now: number;
  /** Besides every channel that is switched on: this one, as if on, with its draft. */
  draft?: { id: string; draft: Draft };
  /** Only this one. */
  only?: string;
  /** The whole week of every one. */
  whole?: boolean;
  /** `TREND_SCAN_CRON`; absent: when channels that follow the Studio are searched is not known. */
  cron?: string | null | undefined;
  /** Its stored facts cannot be read; the others go on. */
  problem?: (channelId: string, e: unknown) => void;
}

/**
 * What the plan is made from, of all channels together: the number of queries
 * does not grow with the channels, nor with their history.
 */
export async function readChannels(db: Db | Tx, which: Which) {
  const { now, draft, only } = which;
  const wanted = only ?? draft?.id;
  const rows = await db
    .select({
      c: channel,
      a: autopilotChannel,
      p: channelPosting,
      d: channelDiscovery,
      stoppedAt: settings.stoppedAt,
      // In this query, as every pass reads it: the searches of the last days.
      scans: sql<
        { date: string; status: TrendScanStatus; at: number }[]
      >`coalesce((
        select json_agg(json_build_object('date', s.date, 'status', s.status,
          'at', extract(epoch from s.created_at) * 1000) order by s.created_at desc)
        from ${trendScan} s
        where s.channel_id = ${channel}."id"
          and s.created_at >= ${new Date(now - 3 * DAY).toISOString()}::timestamptz
      ), '[]'::json)`,
    })
    .from(channel)
    .leftJoin(autopilotChannel, eq(channel.id, autopilotChannel.channelId))
    .leftJoin(channelPosting, eq(channel.id, channelPosting.channelId))
    .leftJoin(channelDiscovery, eq(channel.id, channelDiscovery.channelId))
    .leftJoin(settings, eq(settings.id, 1))
    .where(
      and(
        inUse,
        or(
          only ? undefined : eq(autopilotChannel.on, true),
          wanted ? eq(channel.id, wanted) : undefined,
        ),
      ),
    );
  if (wanted && !rows.some((r) => r.c.id === wanted))
    throw new NotFoundError("Channel not found");
  const ids = rows.map((r) => r.c.id);
  const of = <T extends { channelId: string | null }>(all: T[], id: string) =>
    all.filter((x) => x.channelId === id);
  const since = new Date(
    Math.min(
      now - RECENT,
      ...rows.map((r) => r.a?.plannedThrough?.getTime() ?? now),
    ),
  );
  const starts = await startsSince(db, since);
  if (!ids.length) return { reads: [], starts };
  const ever = await db
    .select({
      channelId: autopilotStart.channelId,
      last: max(autopilotStart.startedAt),
      yeses: sql<number>`count(${autopilotStart.yesAt})`.mapWith(Number),
    })
    .from(autopilotStart)
    .where(inArray(autopilotStart.channelId, ids))
    .groupBy(autopilotStart.channelId);
  // Any post at an hour, even a stopped one, belongs to the owner.
  const posts = await db
    .selectDistinct({ channelId: video.channelId, at: post.plannedAt })
    .from(post)
    .innerJoin(video, eq(video.id, post.videoId))
    .where(
      and(inArray(video.channelId, ids), gte(post.plannedAt, new Date(now))),
    );
  const decisions = await db
    .select({
      id: autopilotDecision.id,
      channelId: autopilotDecision.channelId,
      hour: autopilotDecision.hour,
      kind: autopilotDecision.kind,
      topicId: autopilotDecision.topicId,
      details: autopilotDecision.details,
    })
    .from(autopilotDecision)
    .where(
      and(
        inArray(autopilotDecision.channelId, ids),
        gte(autopilotDecision.hour, new Date(now)),
      ),
    )
    .orderBy(autopilotDecision.id);
  const accounts = await db
    .select({
      channelId: account.channelId,
      platform: account.platform,
      endsAt: account.endsAt,
    })
    .from(account)
    .where(
      and(
        inArray(account.channelId, ids),
        eq(account.state, "connected"),
        isNull(account.closingAt),
      ),
    );

  const readOne = ({
    c,
    a,
    p,
    d: discovery,
    scans,
    stoppedAt,
  }: (typeof rows)[number]): Read => {
    const { id } = c;
    const its = draft?.id === id ? draft.draft : undefined;
    const state = changeAutopilot(stateOf(a ?? undefined), its?.change ?? {});
    const posting = { ...(p ?? DEFAULT_POSTING), ...its?.posting };
    const own = of(starts, id);
    const selections: ChannelFacts["selections"] = new Map();
    const promised: ChannelFacts["promised"] = [];
    const decided = new Set<number>();
    const latest: ChannelFacts["decisions"] = new Map();
    for (const d of of(decisions, id)) {
      if (decides(d.kind)) latest.set(+d.hour!, d.id);
      select(selections, d);
      if (d.kind === "topic_chosen" || d.kind === "topic_asked") {
        const { title, seeFirst } = d.details as {
          title: string;
          seeFirst?: true;
        };
        const its = { title, topicId: d.topicId };
        if (d.kind === "topic_asked" || seeFirst)
          promised.push({ hour: +d.hour!, ...its });
      } else if (d.kind === "hour_opened") decided.delete(+d.hour!);
      else if (["hour_filled", "hour_empty", "hour_missed"].includes(d.kind))
        decided.add(+d.hour!);
    }
    const taken = new Set([
      ...decided,
      ...of(posts, id).map((x) => +x.at),
      ...own.map((v) => Number(v.hour)),
    ]);
    const all = ever.find((e) => e.channelId === id);
    const facts: ChannelFacts = {
      id,
      on: !!its || state.on,
      stopped: !!(stoppedAt || p?.stoppedAt),
      paused: !!a?.pausedAt,
      connected: of(accounts, id).some(
        (x) =>
          c.platforms.includes(x.platform) && (!x.endsAt || +x.endsAt > now),
      ),
      settings: autopilotSettings(state),
      posting,
      topics: null,
      whole: which.whole || id === wanted,
      hours: [],
      taken,
      decisions: latest,
      selections,
      chosen: new Map([...selections].filter(([, s]) => s.actor === "owner")),
      searches: searchesOf(
        discovery,
        posting.timeZone,
        { cron: which.cron ?? null, sources: c.topicSources.length > 0 },
        scans,
      ),
      promised,
      order: c.agentOrder,
      yeses: all?.yeses ?? 0,
      last: all?.last?.getTime() ?? 0,
      starts: own.map((v) => ({
        at: +v.startedAt,
        hour: v.hour && +v.hour,
        kept: !!v.videoId && !v.noAt && v.ended !== "failed",
      })),
    };
    facts.hours = hoursBetween(posting, now, reach(facts, now));
    const from = a?.plannedThrough?.getTime();
    return {
      facts,
      plannedThrough: a?.plannedThrough ?? null,
      pending: a?.pending ?? {},
      over:
        from === undefined ||
        own.some((v) => v.hour && +v.hour >= from && +v.hour <= now) ||
        hoursBetween(p ?? DEFAULT_POSTING, from, now + 1).length > 0,
    };
  };
  const reads: Read[] = [];
  for (const row of rows) {
    try {
      reads.push(readOne(row));
    } catch (e) {
      if (!which.problem || row.c.id === wanted) throw e;
      which.problem(row.c.id, e);
    }
  }
  return { reads, starts };
}

export async function readTopics(
  db: Db | Tx,
  facts: ChannelFacts,
  now: number,
): Promise<ChannelFacts> {
  const at = new Date(now);
  return {
    ...facts,
    topics: await topicFacts(db, facts.id, {
      now: at,
      hour: at,
      settings: facts.settings,
    }),
  };
}

/** One channel with its whole week and its topics. */
export async function factsOf(
  db: Db | Tx,
  id: string,
  now: number,
  draft?: Draft,
  cron?: string | null,
) {
  const { reads } = await readChannels(db, {
    now,
    cron,
    only: id,
    ...(draft && { draft: { id, draft } }),
  });
  return { facts: await readTopics(db, reads[0]!.facts, now) };
}

/**
 * The week of one channel, on or off, with its draft in the place of what is
 * saved. All channels share the day and the AIs, so the plan is that of all:
 * the preview shows it, and an answer of the owner is held against the same.
 */
export async function planWeek(
  db: Db | Tx,
  {
    id,
    draft = {},
    now,
    budget,
    cron,
  }: {
    id: string;
    draft?: Draft;
    now: number;
    budget: Budget;
    cron?: string | null | undefined;
  },
) {
  const { reads, starts } = await readChannels(db, {
    now,
    cron,
    draft: { id, draft },
    // What cannot be read plans nothing; the planner tells about it.
    problem: () => undefined,
  });
  const cap = await capacity(db, budget, now, starts);
  const all: ChannelFacts[] = [];
  for (const { facts } of reads)
    all.push(
      facts.whole || wantsTopics(facts, cap)
        ? await readTopics(db, facts, now)
        : facts,
    );
  const slots = plan(all, cap).slots.filter((s) => s.channelId === id);
  return { facts: all.find((c) => c.id === id)!, slots, cap };
}

/** The next seven days of every channel that is on, in one plan: for the daily view and its messages. */
export async function planAll(db: Db | Tx, now: number, budget: Budget) {
  const { reads, starts } = await readChannels(db, {
    ...{ now, whole: true },
    // What cannot be read plans nothing; the planner tells about it.
    problem: () => undefined,
  });
  const cap = await capacity(db, budget, now, starts);
  const all: ChannelFacts[] = [];
  for (const { facts } of reads) all.push(await readTopics(db, facts, now));
  return { all, slots: plan(all, cap).slots, cap };
}
