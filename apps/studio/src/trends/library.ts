import {
  DEFAULT_DISCOVERY,
  readMark,
  STEP_KINDS,
  TopicDetailQuery,
  TopicTab,
  searchWords,
  type SelectionStatus,
  type Selector,
  type TopicDetail,
  type TopicLibraryItem,
  type TopicLibraryPage,
  type TopicLibraryQuery,
  type TopicSource,
  type VideoStatus,
} from "@media/schema";
import { and, asc, desc, eq, inArray, lt, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { has } from "../api/search.js";
import type { Db } from "../db/client.js";
import {
  autopilotDecision,
  channel,
  channelDiscovery,
  channelPosting,
  post,
  step,
  topicHistory,
  trendScan,
  trendTopic,
  video,
} from "../db/schema.js";
import { NotFoundError, RejectedError } from "../errors.js";
import type { Tx } from "../pipeline/steps.js";
import {
  topicEligible,
  topicOnlyRemoved,
  topicVisible,
} from "./eligibility.js";
import { topicTimeline } from "./history.js";
import { heldActor, heldJoin, heldStatus, usedActor } from "./selection.js";

/** A row of `topicsAt`, as Postgres answers it. */
type Row = {
  id: string;
  channel_id: string;
  channel_name: string;
  title: string;
  url: string;
  source: TopicSource;
  score: number;
  why: string;
  angle: string;
  signal: string;
  tab: TopicTab;
  day: string;
  day_source: TopicLibraryItem["daySource"];
  found_at: string;
  updated_iso: string;
  eligible: boolean;
  removed: boolean;
  visible: boolean;
  selection_status: SelectionStatus | null;
  selection_hour: string | null;
  selector: Selector | null;
  video_id: string | null;
  video_title: string | null;
  video_status: VideoStatus | null;
  g: string;
  label: string;
  k: string;
};

const iso = (column: SQL) =>
  sql`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/** The topics that fit `where`, each with what the library derives of it at `now`. */
function topicsAt(now: Date, where: SQL | undefined): SQL {
  const t = sql`${trendTopic}`;
  const zone = sql`coalesce(${channelPosting.timeZone}, 'UTC')`;
  const last = (kind: "video_created" | "dismissed") =>
    sql`(select max(h.at) from topic_history h where h.topic_id = ${t}."id" and h.kind = ${kind})`;
  return sql`
    select b.*, to_char(b.on_day, 'YYYY-MM-DD') as day,
      ${iso(sql`b.updated_at`)} as updated_iso from (
      select a.*,
        case a.tab
          when 'selected' then (a.held_at at time zone a.zone)::date
          when 'used' then (coalesce(a.used_at, a.created_at) at time zone a.zone)::date
          when 'dismissed' then (coalesce(a.dismissed_at, a.created_at) at time zone a.zone)::date
          else a.scan_date
        end as on_day,
        case
          when a.tab = 'selected' then 'selection'
          when a.tab = 'used' and a.used_at is not null then 'video'
          when a.tab = 'dismissed' and a.dismissed_at is not null then 'dismissal'
          when a.tab in ('used', 'dismissed') then 'discovery'
          else 'search'
        end as day_source,
        case a.tab when 'selected' then a.held_status end as selection_status,
        case a.tab when 'selected' then ${iso(sql`a.held_at`)} end as selection_hour,
        case a.tab when 'selected' then a.held_actor when 'used' then a.used_actor end as selector
      from (
        select ${t}."id", ${t}."channel_id", ${channel.name} as channel_name,
          ${t}."title", ${t}."url", ${t}."source", ${t}."score"::int as score,
          ${t}."why", ${t}."angle", ${t}."signal", ${t}."created_at",
          once.updated_at,
          ${iso(sql`${t}."created_at"`)} as found_at,
          placed.tab,
          ${topicEligible(now)} as eligible,
          ${topicOnlyRemoved(now)} as removed,
          ${topicVisible(now)} as visible,
          ${zone} as zone,
          ${trendScan.date} as scan_date,
          held.hour as held_at,
          ${heldStatus} as held_status,
          ${heldActor} as held_actor,
          once.used_at, once.dismissed_at,
          ${usedActor} as used_actor,
          ${video.id} as video_id, ${video.title} as video_title, ${video.status} as video_status
        from ${trendTopic}
        join ${channel} on ${channel.id} = ${t}."channel_id"
        join ${trendScan} on ${trendScan.id} = ${t}."scan_id"
        left join ${channelPosting} on ${channelPosting.channelId} = ${t}."channel_id"
        left join ${video} on ${video.id} = ${t}."video_id"
        ${heldJoin(now)}
        -- Each worked out once per row: offset 0 keeps Postgres from copying
        -- the subquery into every place that reads it, and the order stays.
        cross join lateral (select case
          when ${t}."status" = 'used' then 'used'
          when ${t}."status" = 'dismissed' then 'dismissed'
          when held.kind is not null then 'selected'
          when ${t}."scan_id" = (
            select s.id from trend_scan s
            where s.channel_id = ${t}."channel_id" and s.status = 'done'
            order by s.created_at desc, s.id desc limit 1
          ) then 'new'
          else 'previous'
        end as tab offset 0) placed
        cross join lateral (select
          coalesce((
            select max(h.at) from topic_history h where h.topic_id = ${t}."id"
          ), ${t}."created_at") as updated_at,
          coalesce(${video.createdAt}, ${last("video_created")}) as used_at,
          ${last("dismissed")} as dismissed_at
          offset 0) once
        ${where ? sql`where ${where}` : sql``}
      ) a
    ) b`;
}

function toItem(r: Row): Omit<TopicLibraryItem, "group"> {
  return {
    id: r.id,
    channelId: r.channel_id,
    channelName: r.channel_name,
    title: r.title,
    url: r.url,
    source: r.source,
    score: r.score,
    why: r.why,
    angle: r.angle,
    signal: r.signal,
    tab: r.tab,
    day: r.day,
    daySource: r.day_source,
    foundAt: r.found_at,
    updatedAt: r.updated_iso,
    eligible: r.eligible,
    removed: r.removed,
    selection: r.selection_status && {
      status: r.selection_status,
      actor: r.selector!,
      hour: r.selection_hour!,
    },
    selector: r.selector,
    video: r.video_id
      ? { id: r.video_id, title: r.video_title!, status: r.video_status! }
      : null,
  };
}

/** What a topic is searched in, here and in command search. */
export const topicText = (
  title: SQL,
  angle: SQL,
  why: SQL,
  source: SQL,
): SQL => sql`concat_ws(' ', ${title}, ${angle}, ${why},
  ${source} ->> 'type', replace(${source} ->> 'type', '_', ' '),
  ${source} ->> 'query', ${source} ->> 'url', ${source} ->> 'language')`;

function filters(q: TopicLibraryQuery): SQL {
  const words = q.q ? searchWords(q.q) : [];
  const text = topicText(sql`x.title`, sql`x.angle`, sql`x.why`, sql`x.source`);
  return (
    and(
      sql`x.visible`,
      words.length ? has(text, words) : undefined,
      q.source ? sql`x.source ->> 'type' = ${q.source}` : undefined,
      q.selector ? sql`x.selector = ${q.selector}` : undefined,
      q.eligibility
        ? sql`x.eligible = ${q.eligibility === "eligible"}`
        : undefined,
      q.selectionStatus
        ? sql`x.selection_status = ${q.selectionStatus}`
        : undefined,
      q.videoStatus ? sql`x.video_status = ${q.videoStatus}` : undefined,
      q.minScore === undefined ? undefined : sql`x.score >= ${q.minScore}`,
      q.maxScore === undefined ? undefined : sql`x.score <= ${q.maxScore}`,
      q.from ? sql`x.on_day >= ${q.from}::date` : undefined,
      q.to ? sql`x.on_day <= ${q.to}::date` : undefined,
    ) ?? sql`true`
  );
}

/** The group's place in the order, and what it is called. */
function grouping(group: TopicLibraryQuery["group"]): {
  g: SQL;
  key: SQL;
  label: SQL;
} {
  const same = (e: SQL) => ({ g: e, key: e, label: e });
  switch (group) {
    case "day":
      return same(sql`x.day`);
    case "week":
      return same(sql`to_char(x.on_day, 'IYYY-"W"IW')`);
    case "month":
      return same(sql`to_char(x.on_day, 'YYYY-MM')`);
    case "channel":
      return {
        g: sql`lower(x.channel_name) || ' ' || x.channel_id::text`,
        key: sql`x.channel_id::text`,
        label: sql`x.channel_name`,
      };
    case "source":
      return same(sql`x.source ->> 'type'`);
    case "status": {
      const order = sql.raw(`array['${TopicTab.options.join("','")}']`);
      return {
        g: sql`array_position(${order}, x.tab)::text`,
        key: sql`x.tab`,
        label: sql`x.tab`,
      };
    }
    case "selector":
      return {
        g: sql`coalesce(x.selector, 'z')`,
        key: sql`coalesce(x.selector, 'none')`,
        label: sql`coalesce(x.selector, 'none')`,
      };
    case "none":
      return same(sql`''::text`);
  }
}

const SORTS = {
  // The column itself, so the page can be read in the index's order.
  found: { value: sql`x.created_at`, type: "timestamptz" },
  updated: { value: sql`extract(epoch from x.updated_at)`, type: "numeric" },
  day: { value: sql`(x.on_day - date '2000-01-01')`, type: "numeric" },
  score: { value: sql`x.score`, type: "numeric" },
  title: { value: sql`lower(x.title) collate "C"`, type: "text" },
} as const;

const byHour = (q: TopicLibraryQuery) =>
  q.tab === "selected" && q.sort === "day";

/** `asOf` keeps one time for all pages, so windows and hours do not move between them. */
const Cursor = z.tuple([
  z.string(),
  z.iso.datetime(),
  z.string(),
  z.string(),
  z.uuid(),
]);
const CURSOR_HOLDS_MS = 3_600_000;

const CURSOR_VALUE = {
  numeric: /^-?\d+(\.\d+)?$/,
  timestamptz: /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?[+-]\d\d(:\d\d)?$/,
  text: /^/,
};

function readCursor(q: TopicLibraryQuery, shape: string) {
  if (!q.cursor) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(q.cursor, "base64url").toString());
  } catch {
    value = undefined;
  }
  const read = Cursor.safeParse(value);
  if (
    !read.success ||
    read.data[0] !== shape ||
    !CURSOR_VALUE[SORTS[q.sort].type].test(read.data[3])
  )
    throw new RejectedError("invalid cursor", []);
  const [, asOf, g, k, id] = read.data;
  return { asOf: new Date(asOf), g, k, id };
}

/** The queries of one page; `page` is the one the index must serve. */
export function librarySql(
  q: TopicLibraryQuery,
  now: Date,
  after?: ReturnType<typeof readCursor>,
) {
  const all = topicsAt(
    now,
    q.channelId ? eq(trendTopic.channelId, q.channelId) : undefined,
  );
  const found = sql`select * from (${all}) x where ${filters(q)}`;
  const { g, key, label } = grouping(q.group);
  // Selected by day is by its planned instant: within a day of a grouping, and
  // across all pages. Other tabs have no hour, so their days stay days.
  const sort = byHour(q)
    ? { value: sql`extract(epoch from x.held_at)`, type: "numeric" as const }
    : SORTS[q.sort];
  const dir = sql.raw(q.order);
  // Days, weeks and months run like the list; names always forward.
  const dated = ["day", "week", "month"].includes(q.group);
  const gDir = sql.raw(dated ? q.order : "asc");
  const keyed = sql`
      select x.*, (${g}) collate "C" as g, ${key} as gkey, ${label} as label,
        ${sort.value} as k
      from (${found}) x
      ${q.tab ? sql`where x.tab = ${q.tab}` : sql``}`;
  const past = (dir: boolean) => sql.raw(dir ? ">" : "<");
  const up = q.order === "asc";
  // Without grouping `g` is one value: left out, the index's order serves.
  const grouped = q.group !== "none";
  let seek = sql``;
  if (after) {
    const k = sql`${after.k}::${sql.raw(sort.type)}`;
    const within = sql`(y.k ${past(up)} ${k}
        or (y.k = ${k} and y.id ${past(up)} ${after.id}::uuid))`;
    seek = grouped
      ? sql`where y.g ${past(!dated || up)} ${after.g}
            or (y.g = ${after.g} and ${within})`
      : // The first condition bounds an index scan; the second is exact.
        sql`where y.k ${sql.raw(up ? ">=" : "<=")} ${k} and ${within}`;
  }
  const page = sql`
      select y.*, y.k::text as k from (${keyed}) y ${seek}
      order by ${grouped ? sql`y.g ${gDir},` : sql``} y.k ${dir}, y.id ${dir}
      limit ${q.limit + 1}`;
  return { found, keyed, page, gDir };
}

export class TopicLibrary {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async list(q: TopicLibraryQuery): Promise<TopicLibraryPage> {
    // The cursor's value is of another kind by the hour.
    const shape = `${q.group}.${q.sort}.${q.order}${byHour(q) ? ".hour" : ""}`;
    const after = readCursor(q, shape);
    let now = this.now();
    const age = after ? now.getTime() - after.asOf.getTime() : -1;
    if (age >= 0 && age < CURSOR_HOLDS_MS) now = after!.asOf;

    const { found, keyed, page: pageQuery, gDir } = librarySql(q, now, after);
    return this.db.transaction(
      async (tx) => {
        const rows = async <T>(query: SQL) =>
          (await tx.execute(query)).rows as T[];
        const page = await rows<Row & { gkey: string }>(pageQuery);
        const counted = await rows<{ tab: TopicTab; n: number }>(
          sql`select x.tab, count(*)::int as n from (${found}) x group by x.tab`,
        );
        const groups = await rows<{
          key: string;
          label: string;
          count: number;
        }>(sql`
          select y.gkey as key, y.label, count(*)::int as count
          from (${keyed}) y group by y.g, y.gkey, y.label order by y.g ${gDir}`);
        const counts = Object.fromEntries(
          TopicTab.options.map((t) => [
            t,
            counted.find((c) => c.tab === t)?.n ?? 0,
          ]),
        ) as TopicLibraryPage["counts"];
        const shown = page.slice(0, q.limit);
        const end = shown.at(-1);
        return {
          items: shown.map((r) => ({ ...toItem(r), group: r.gkey })),
          counts,
          total: groups.reduce((n, group) => n + group.count, 0),
          groups,
          next:
            end && page.length > q.limit
              ? Buffer.from(
                  JSON.stringify([
                    shape,
                    now.toISOString(),
                    end.g,
                    end.k,
                    end.id,
                  ]),
                ).toString("base64url")
              : null,
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  /** One topic of this channel with all that is known of it, archived or not. */
  async detail(
    channelId: string,
    topicId: string,
    q: TopicDetailQuery = TopicDetailQuery.parse({}),
  ): Promise<TopicDetail> {
    return this.db.transaction(
      async (tx) => this.read(tx, channelId, topicId, q),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  private async read(
    tx: Tx,
    channelId: string,
    topicId: string,
    q: TopicDetailQuery,
  ): Promise<TopicDetail> {
    const mine = and(
      eq(trendTopic.id, topicId),
      eq(trendTopic.channelId, channelId),
    )!;
    const [found] = await tx
      .select({ t: trendTopic, s: trendScan })
      .from(trendTopic)
      .innerJoin(trendScan, eq(trendScan.id, trendTopic.scanId))
      .where(mine);
    if (!found) throw new NotFoundError(`unknown topic ${topicId}`);
    const { t, s } = found;
    const [row] = (await tx.execute(topicsAt(this.now(), mine))).rows as Row[];
    const { entries, next } = await topicTimeline(tx, {
      channelId,
      topicId,
      before: q.timelineBefore,
      limit: q.timelineLimit,
    });
    const d = autopilotDecision;
    const decisions = await tx
      .select({
        id: d.id,
        at: d.at,
        hour: d.hour,
        kind: d.kind,
        videoId: d.videoId,
        details: d.details,
      })
      .from(d)
      .where(
        and(
          eq(d.topicId, topicId),
          eq(d.channelId, channelId),
          q.decisionsBefore ? lt(d.id, q.decisionsBefore) : undefined,
        ),
      )
      .orderBy(desc(d.id))
      .limit(q.decisionsLimit + 1);
    // From the whole history, not only the entries of this answer.
    const past = await tx
      .select({
        id: topicHistory.videoId,
        kind: topicHistory.kind,
        agent: topicHistory.agent,
        at: topicHistory.at,
      })
      .from(topicHistory)
      .where(eq(topicHistory.topicId, topicId))
      .orderBy(asc(topicHistory.at), asc(topicHistory.id));
    const ids = [
      ...new Set(
        [t.videoId, ...past.map((h) => h.id)].filter((v) => v !== null),
      ),
    ];
    const videos = ids.length
      ? await tx
          .select({
            id: video.id,
            title: video.title,
            status: video.status,
            createdAt: video.createdAt,
            startAt: video.startAt,
          })
          .from(video)
          .where(and(inArray(video.id, ids), eq(video.channelId, channelId)))
          .orderBy(desc(video.createdAt))
      : [];
    // Named columns: a post also holds sealed upload addresses and keys.
    const posts = videos.length
      ? await tx
          .select({
            videoId: post.videoId,
            platform: post.platform,
            state: post.state,
            plannedAt: post.plannedAt,
            postedAt: post.postedAt,
            link: post.link,
            problem: post.problem,
          })
          .from(post)
          .where(
            inArray(
              post.videoId,
              videos.map((v) => v.id),
            ),
          )
          .orderBy(asc(post.platform))
      : [];
    // Named columns: a step's input and output can be large.
    const steps = videos.length
      ? await tx
          .selectDistinctOn([step.videoId, step.kind], {
            videoId: step.videoId,
            kind: step.kind,
            version: step.version,
            status: step.status,
            stale: step.stale,
            failure: step.failure,
            updatedAt: step.updatedAt,
          })
          .from(step)
          .where(
            inArray(
              step.videoId,
              videos.map((v) => v.id),
            ),
          )
          .orderBy(step.videoId, step.kind, desc(step.version))
      : [];
    const [windows] = await tx
      .select({
        eligibleDays: channelDiscovery.eligibleDays,
        retentionDays: channelDiscovery.retentionDays,
      })
      .from(channelDiscovery)
      .where(eq(channelDiscovery.channelId, channelId));
    const [zone] = await tx
      .select({ timeZone: channelPosting.timeZone })
      .from(channelPosting)
      .where(eq(channelPosting.channelId, channelId));
    const mark = readMark(t.mark);
    const gone = [...new Set(past.map((h) => h.id))].filter(
      (id) => id !== null && !videos.some((v) => v.id === id),
    ) as string[];
    const time = (at: Date | null) => at?.toISOString() ?? null;
    const when = (id: string, kind: string) =>
      time(past.find((h) => h.id === id && h.kind === kind)?.at ?? null);
    return {
      topic: toItem(row!),
      archived: !row!.visible,
      evidence: {
        rank: t.rank,
        signal: t.signal,
        publishedAt: time(t.publishedAt),
        summary: t.summary,
        scoring: t.scoring,
      },
      mark: mark && {
        sensitive: mark.sensitive,
        reason: mark.reason,
        subject: mark.subject,
        area: mark.area,
        never: mark.never,
      },
      scoredBy:
        t.scoring?.agent ??
        past.find((h) => h.kind === "scored")?.agent ??
        null,
      channel: {
        eligibleDays: windows?.eligibleDays ?? DEFAULT_DISCOVERY.eligibleDays,
        retentionDays:
          windows?.retentionDays ?? DEFAULT_DISCOVERY.retentionDays,
        timeZone: zone?.timeZone ?? "UTC",
      },
      scan: {
        id: s.id,
        date: s.date,
        status: s.status,
        completedAt: time(s.completedAt),
        candidates: s.candidates,
        sources: s.sources,
      },
      timeline: entries.map((e) => ({
        id: e.id,
        at: e.at,
        kind: e.kind,
        actor: e.actor,
        agent: e.agent,
        videoId: e.videoId,
        data: e.data,
      })),
      timelineNext: next,
      decisionsNext:
        decisions.length > q.decisionsLimit
          ? decisions[q.decisionsLimit - 1]!.id
          : null,
      decisions: decisions.slice(0, q.decisionsLimit).map((x) => ({
        ...x,
        at: x.at.toISOString(),
        hour: time(x.hour),
      })),
      videos: videos.map((v) => ({
        ...v,
        createdAt: v.createdAt.toISOString(),
        startAt: time(v.startAt),
        steps: steps
          .filter((x) => x.videoId === v.id)
          .sort(
            (a, b) => STEP_KINDS.indexOf(a.kind) - STEP_KINDS.indexOf(b.kind),
          )
          .map((x) => ({
            kind: x.kind,
            version: x.version,
            status: x.status,
            stale: x.stale,
            failure: x.failure,
            updatedAt: x.updatedAt.toISOString(),
          })),
        posts: posts
          .filter((p) => p.videoId === v.id)
          .map((p) => ({
            platform: p.platform,
            state: p.state,
            link: p.link,
            problem: p.problem,
            plannedAt: p.plannedAt.toISOString(),
            postedAt: time(p.postedAt),
          })),
      })),
      deletedVideos: gone.map((id) => ({
        id,
        createdAt: when(id, "video_created"),
        deletedAt: when(id, "video_deleted"),
      })),
    };
  }
}
