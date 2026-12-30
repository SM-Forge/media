import {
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
import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { has } from "../api/search.js";
import type { Db } from "../db/client.js";
import {
  autopilotDecision,
  channel,
  channelPosting,
  post,
  trendScan,
  trendTopic,
  video,
} from "../db/schema.js";
import { NotFoundError, RejectedError } from "../errors.js";
import type { Tx } from "../pipeline/steps.js";
import { topicEligible, topicSelected, topicVisible } from "./eligibility.js";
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
  tab: TopicTab;
  day: string;
  found_at: string;
  eligible: boolean;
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
    select b.*, to_char(b.on_day, 'YYYY-MM-DD') as day from (
      select a.*,
        case a.tab
          when 'selected' then (a.held_at at time zone a.zone)::date
          when 'used' then (a.used_at at time zone a.zone)::date
          when 'dismissed' then (a.dismissed_at at time zone a.zone)::date
          else a.scan_date
        end as on_day,
        case a.tab when 'selected' then a.held_status end as selection_status,
        case a.tab when 'selected' then ${iso(sql`a.held_at`)} end as selection_hour,
        case a.tab when 'selected' then a.held_actor when 'used' then a.used_actor end as selector
      from (
        select ${t}."id", ${t}."channel_id", ${channel.name} as channel_name,
          ${t}."title", ${t}."url", ${t}."source", ${t}."score"::int as score,
          ${t}."why", ${t}."angle", ${t}."created_at",
          ${iso(sql`${t}."created_at"`)} as found_at,
          case
            when ${t}."status" = 'used' then 'used'
            when ${t}."status" = 'dismissed' then 'dismissed'
            when ${topicSelected(now)} then 'selected'
            when ${t}."scan_id" = (
              select s.id from trend_scan s
              where s.channel_id = ${t}."channel_id" and s.status = 'done'
              order by s.created_at desc, s.id desc limit 1
            ) then 'new'
            else 'previous'
          end as tab,
          ${topicEligible(now)} as eligible,
          ${topicVisible(now)} as visible,
          ${zone} as zone,
          ${trendScan.date} as scan_date,
          held.hour as held_at,
          ${heldStatus} as held_status,
          ${heldActor} as held_actor,
          coalesce(${video.createdAt}, ${last("video_created")}, ${t}."created_at") as used_at,
          coalesce(${last("dismissed")}, ${t}."created_at") as dismissed_at,
          ${usedActor} as used_actor,
          ${video.id} as video_id, ${video.title} as video_title, ${video.status} as video_status
        from ${trendTopic}
        join ${channel} on ${channel.id} = ${t}."channel_id"
        join ${trendScan} on ${trendScan.id} = ${t}."scan_id"
        left join ${channelPosting} on ${channelPosting.channelId} = ${t}."channel_id"
        left join ${video} on ${video.id} = ${t}."video_id"
        ${heldJoin(now)}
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
    tab: r.tab,
    day: r.day,
    foundAt: r.found_at,
    eligible: r.eligible,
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

function filters(q: TopicLibraryQuery): SQL {
  const words = q.q ? searchWords(q.q) : [];
  const text = sql`concat_ws(' ', x.title, x.angle, x.why,
    x.source ->> 'type', replace(x.source ->> 'type', '_', ' '),
    x.source ->> 'query', x.source ->> 'url', x.source ->> 'language')`;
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
  found: { value: sql`extract(epoch from x.created_at)`, type: "numeric" },
  day: { value: sql`(x.on_day - date '2000-01-01')`, type: "numeric" },
  score: { value: sql`x.score`, type: "numeric" },
  title: { value: sql`lower(x.title) collate "C"`, type: "text" },
} as const;

/** `asOf` keeps one time for all pages, so windows and hours do not move between them. */
const Cursor = z.tuple([
  z.string(),
  z.iso.datetime(),
  z.string(),
  z.string(),
  z.uuid(),
]);
const CURSOR_HOLDS_MS = 3_600_000;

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
    (q.sort !== "title" && !/^-?\d+(\.\d+)?$/.test(read.data[3]))
  )
    throw new RejectedError("invalid cursor", []);
  const [, asOf, g, k, id] = read.data;
  return { asOf: new Date(asOf), g, k, id };
}

export class TopicLibrary {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async list(q: TopicLibraryQuery): Promise<TopicLibraryPage> {
    const shape = `${q.group}.${q.sort}.${q.order}`;
    const after = readCursor(q, shape);
    let now = this.now();
    const age = after ? now.getTime() - after.asOf.getTime() : -1;
    if (age >= 0 && age < CURSOR_HOLDS_MS) now = after!.asOf;

    const all = topicsAt(
      now,
      q.channelId ? eq(trendTopic.channelId, q.channelId) : undefined,
    );
    const found = sql`select * from (${all}) x where ${filters(q)}`;
    const { g, key, label } = grouping(q.group);
    const sort = SORTS[q.sort];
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
    const seek = after
      ? sql`where y.g ${past(!dated || up)} ${after.g}
          or (y.g = ${after.g} and (y.k ${past(up)} ${after.k}::${sql.raw(sort.type)}
            or (y.k = ${after.k}::${sql.raw(sort.type)} and y.id ${past(up)} ${after.id}::uuid)))`
      : sql``;

    return this.db.transaction(
      async (tx) => {
        const rows = async <T>(query: SQL) =>
          (await tx.execute(query)).rows as T[];
        const page = await rows<Row & { gkey: string }>(sql`
          select y.*, y.k::text as k from (${keyed}) y ${seek}
          order by y.g ${gDir}, y.k ${dir}, y.id ${dir}
          limit ${q.limit + 1}`);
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
  async detail(channelId: string, topicId: string): Promise<TopicDetail> {
    return this.db.transaction(
      async (tx) => this.read(tx, channelId, topicId),
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  private async read(
    tx: Tx,
    channelId: string,
    topicId: string,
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
    const { entries } = await topicTimeline(tx, {
      channelId,
      topicId,
      limit: 1000,
    });
    const d = autopilotDecision;
    const decisions = await tx
      .select({
        id: d.id,
        at: d.at,
        hour: d.hour,
        kind: d.kind,
        videoId: d.videoId,
      })
      .from(d)
      .where(and(eq(d.topicId, topicId), eq(d.channelId, channelId)))
      .orderBy(desc(d.id))
      .limit(200);
    const ids = [
      ...new Set(
        [t.videoId, ...entries.map((e) => e.videoId)].filter((v) => v !== null),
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
    const time = (at: Date | null) => at?.toISOString() ?? null;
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
      decisions: decisions.map((x) => ({
        ...x,
        at: x.at.toISOString(),
        hour: time(x.hour),
      })),
      videos: videos.map((v) => ({
        ...v,
        createdAt: v.createdAt.toISOString(),
        startAt: time(v.startAt),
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
    };
  }
}
