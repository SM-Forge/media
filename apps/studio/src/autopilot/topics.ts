import {
  autopilotSettings,
  bothMarks,
  foldText,
  MAX_KNOWN_SUBJECTS,
  MAX_MARKED_TEXTS,
  readMark,
  SUBJECT_REST_DAYS,
  topicKeys,
  wordsOf,
  type AutopilotSettings,
  type MarkedText,
  type MarkRequest,
  type StoredMark,
  type TopicInput,
} from "@media/schema";
import { and, eq, getTableColumns, inArray, or, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import {
  autopilotChannel,
  autopilotMark,
  post,
  trendScan,
  trendTopic,
  video,
} from "../db/schema.js";
import { videoKeys } from "../domain/index.js";
import {
  topicFresh,
  topicRemoved,
  topicSelected,
} from "../trends/eligibility.js";
import type { Tx } from "../pipeline/steps.js";
import { remember } from "./remember.js";
import { stateOf } from "./settings.js";
import type { Candidate, TopicFacts, UsedTopic } from "./topics-choose.js";

// The stored facts for choosing topics (#399), and what the daily search is
// asked to mark. Every read here is of one channel. Nothing starts a video.

const DAY = 86_400_000;

/** Two texts with the same words. Unlike `titleKey`, short ones count too. */
const textKey = remember(
  (text) => `text:${wordsOf(text).join(" ") || foldText(text).trim()}`,
);
/** What a video is known by. */
const keysOf = remember((its): readonly string[] => {
  const v = JSON.parse(its) as { title: string; topic: TopicInput };
  return [
    ...videoKeys(v),
    textKey(v.title),
    ...(v.topic.type === "text" ? [textKey(v.topic.text)] : []),
  ];
});

/** What the search is told of a video that no found topic stands behind. */
function videoText(v: { title: string; topic: TopicInput }): string {
  const more =
    v.topic.type === "text" && textKey(v.topic.text) !== textKey(v.title)
      ? ` — ${v.topic.text}`
      : "";
  return clean(`${v.title}${more}`);
}
const clean = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 300);

/** A topic the planner already gave an hour, before there is a video. */
export interface PlannedTopic {
  /** Null: an own idea. */
  topicId: string | null;
  title: string;
  at: Date;
}

type Marks = ReadonlyMap<string, StoredMark>;
const markIn = (marks: Marks, text: string) => marks.get(clean(text)) ?? null;

async function settingsOf(
  db: Db | Tx,
  channelId: string,
): Promise<AutopilotSettings> {
  const [row] = await db
    .select()
    .from(autopilotChannel)
    .where(eq(autopilotChannel.channelId, channelId));
  return autopilotSettings(stateOf(row));
}

async function marksOf(db: Db | Tx, channelId: string): Promise<Marks> {
  const rows = await db
    .select({ text: autopilotMark.text, mark: autopilotMark.mark })
    .from(autopilotMark)
    .where(eq(autopilotMark.channelId, channelId));
  return new Map(
    rows.flatMap(({ text, mark }) => {
      const read = readMark(mark);
      return read ? [[text, read] as const] : [];
    }),
  );
}

/**
 * Neither used nor dismissed, and found within the channel's days of
 * eligibility; an older one only if it is selected, and then for its hour.
 */
async function foundTopics(
  db: Db | Tx,
  channelId: string,
  now: Date,
  marks: Marks,
): Promise<Candidate[]> {
  const rows = await db
    .select({
      ...getTableColumns(trendTopic),
      removed: sql<boolean>`${topicRemoved}`,
      fresh: sql<boolean>`${topicFresh(now)}`,
      // A failed search changes nothing here: only one that was done counts.
      older: sql<boolean>`(select date from ${trendScan} where id = ${trendTopic}."scan_id") < (select max(date) from ${trendScan} where channel_id = ${trendTopic}."channel_id" and status = 'done')`,
    })
    .from(trendTopic)
    .where(
      and(
        eq(trendTopic.channelId, channelId),
        eq(trendTopic.status, "new"),
        or(topicFresh(now), topicSelected(now)),
      ),
    );
  return rows.map((t) => ({
    topicId: t.id,
    title: t.title,
    angle: t.angle,
    why: t.why,
    points: t.score,
    order: t.createdAt.getTime(),
    keys: [...t.keys, textKey(t.title)],
    mark: bothMarks(readMark(t.mark), markIn(marks, t.title)),
    ...(!t.fresh && { selectedOnly: true }),
    ...(t.removed && { removed: true }),
    ...(t.older && { older: true }),
  }));
}

const ownIdeas = (ideas: readonly string[], marks: Marks): Candidate[] =>
  ideas.map((title, order) => ({
    topicId: null,
    title,
    angle: "",
    why: "It is from your own list.",
    points: null,
    order,
    keys: [...topicKeys({ title }), textKey(title)],
    mark: markIn(marks, title),
  }));

/** Of the owner's own ideas, as `topicRemoved` is of the found topics; in small letters. */
async function removedIdeas(
  db: Db | Tx,
  channelId: string,
): Promise<ReadonlySet<string>> {
  const { rows } = await db.execute<{ title: string }>(sql`
    select distinct lower(r.details ->> 'title') as title
    from autopilot_decision r
    where r.channel_id = ${channelId} and r.topic_id is null
      and r.kind = 'topic_released' and r.details ->> 'why' = 'removed'
      and not exists (
        select 1 from autopilot_decision c
        where c.channel_id = r.channel_id and c.topic_id is null
          and c.kind = 'topic_chosen' and c.id > r.id
          and lower(c.details ->> 'title') = lower(r.details ->> 'title')
      )`);
  return new Set(rows.map((r) => r.title));
}

type Video = UsedTopic & { text: string };

/** Every video of the channel, however it was made: the same one is never made twice. */
async function videosOf(
  db: Db | Tx,
  channelId: string,
  marks: Marks,
): Promise<Video[]> {
  const rows = await db
    .select({
      id: video.id,
      title: video.title,
      topic: video.topic,
      startAt: video.startAt,
      createdAt: video.createdAt,
    })
    .from(video)
    .where(eq(video.channelId, channelId));
  if (rows.length === 0) return [];
  // The last hour the viewers see it, on any platform.
  const seen = await db
    .select({
      videoId: post.videoId,
      at: sql<string>`max(coalesce(${post.postedAt}, ${post.plannedAt}))`,
    })
    .from(post)
    .innerJoin(video, eq(video.id, post.videoId))
    .where(eq(video.channelId, channelId))
    .groupBy(post.videoId);
  const seenAt = new Map(seen.map((s) => [s.videoId, new Date(s.at)]));
  const from = await db
    .select({ videoId: trendTopic.videoId, mark: trendTopic.mark })
    .from(trendTopic)
    .where(
      and(eq(trendTopic.channelId, channelId), eq(trendTopic.status, "used")),
    );
  const topicMarks = new Map(from.map((t) => [t.videoId, readMark(t.mark)]));
  return rows.map((v) => {
    const text = videoText(v);
    const mark = bothMarks(topicMarks.get(v.id) ?? null, markIn(marks, text));
    return {
      title: v.title,
      text,
      keys: keysOf(JSON.stringify({ title: v.title, topic: v.topic })),
      subject: mark?.subject ?? "",
      area: mark?.area ?? "",
      at: (seenAt.get(v.id) ?? v.startAt ?? v.createdAt).getTime(),
    };
  });
}

async function plannedTopics(
  db: Db | Tx,
  planned: readonly PlannedTopic[],
  marks: Marks,
): Promise<UsedTopic[]> {
  const ids = planned.flatMap((p) => p.topicId ?? []);
  const rows =
    ids.length > 0
      ? await db
          .select({
            id: trendTopic.id,
            keys: trendTopic.keys,
            mark: trendTopic.mark,
          })
          .from(trendTopic)
          .where(inArray(trendTopic.id, ids))
      : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return planned.map((p) => {
    const row = p.topicId === null ? undefined : byId.get(p.topicId);
    const mark = bothMarks(readMark(row?.mark), markIn(marks, p.title));
    return {
      title: p.title,
      keys: [...(row?.keys ?? topicKeys(p)), textKey(p.title)],
      subject: mark?.subject ?? "",
      area: mark?.area ?? "",
      at: p.at.getTime(),
    };
  });
}

/**
 * The facts for `chooseTopics`: for one posting hour of one channel, as they
 * are stored now. `planned` holds the hours that have a topic but no video yet.
 */
export async function topicFacts(
  db: Db | Tx,
  channelId: string,
  {
    hour,
    now,
    settings: draft,
    planned = [],
  }: {
    hour: Date;
    now: Date;
    settings?: AutopilotSettings;
    planned?: readonly PlannedTopic[];
  },
): Promise<TopicFacts> {
  const settings = draft ?? (await settingsOf(db, channelId));
  const marks = await marksOf(db, channelId);
  const removed = await removedIdeas(db, channelId);
  return {
    at: hour.getTime(),
    settings,
    candidates: [
      ...ownIdeas(settings.ideas, marks).map((c) =>
        removed.has(c.title.toLowerCase()) ? { ...c, removed: true } : c,
      ),
      ...(await foundTopics(db, channelId, now, marks)),
    ],
    used: [
      ...(await videosOf(db, channelId, marks)),
      ...(await plannedTopics(db, planned, marks)),
    ],
  };
}

/**
 * What the next search marks besides its own topics, in the same run: the
 * owner's ideas, videos without a subject, and topics no mark was read of.
 * Each text is asked about once, and again only when the owner's list grew.
 */
export async function toMark(
  tx: Tx,
  channelId: string,
  now: Date,
): Promise<MarkRequest> {
  const { ideas, never } = await settingsOf(tx, channelId);
  const marks = await marksOf(tx, channelId);
  const candidates = [
    ...ownIdeas(ideas, marks),
    ...(await foundTopics(tx, channelId, now, marks)),
  ];
  const since = now.getTime() - SUBJECT_REST_DAYS * DAY;
  const videos = (await videosOf(tx, channelId, marks))
    .filter((v) => v.at > since)
    .sort((a, b) => b.at - a.at);
  const unchecked = candidates.filter(
    ({ mark }) => !mark || never.some((n) => !mark.asked.includes(n)),
  );
  const texts = [
    ...unchecked.filter((c) => c.topicId === null).map((c) => clean(c.title)),
    ...videos.filter((v) => !v.subject).map((v) => v.text),
    ...unchecked.filter((c) => c.topicId !== null).map((c) => clean(c.title)),
  ].filter(Boolean);
  const known = new Map(
    [...videos, ...candidates.flatMap((c) => c.mark ?? [])]
      .filter((k) => k.subject)
      .map(({ subject, area }) => [subject, { subject, area }]),
  );
  return {
    never,
    known: [...known.values()].slice(0, MAX_KNOWN_SUBJECTS),
    texts: [...new Set(texts)].slice(0, MAX_MARKED_TEXTS),
  };
}

/** Keeps the search's answers about the texts it was asked about, and no others. */
export async function storeMarks(
  tx: Tx,
  channelId: string,
  asked: MarkRequest,
  answers: readonly MarkedText[],
): Promise<void> {
  const before = await marksOf(tx, channelId);
  for (const text of asked.texts) {
    const its = answers.find((a) => a.text === text);
    if (!its) continue;
    // An earlier "sensitive" is not taken back by a second look.
    const mark = bothMarks(before.get(text) ?? null, {
      ...its.mark,
      asked: asked.never,
    })!;
    await tx
      .insert(autopilotMark)
      .values({ channelId, text, mark })
      .onConflictDoUpdate({
        target: [autopilotMark.channelId, autopilotMark.text],
        set: { mark },
      });
  }
}
