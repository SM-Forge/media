import { z } from "zod";
import { TopicSource } from "./channel.js";
import { AgentId, Id, Language } from "./common.js";
import { StepFailure } from "./steps.js";
import {
  MarkAnswer,
  MarkedText,
  MarkRequest,
  TextAnswers,
  TopicMark,
} from "./topic-mark.js";

// Trend discovery (PRD FR-TP-2, TRD §7 `trend_scan`): the worker fetches a
// channel's topic sources, drops what was already used or suggested, and an
// agent scores the rest.

/** Most topics one scan returns: the daily list the owner reads. */
export const MAX_TREND_TOPICS = 10;

const HttpUrl = z.url({ protocol: /^https?$/ });

/** What the `trend_scan` job gets. */
export const TrendScanInput = z.strictObject({
  channel: z.strictObject({
    name: z.string().min(1).max(60),
    language: Language,
    /** What the channel covers, in the owner's words; may be empty. */
    brief: z.string().max(1000),
  }),
  sources: z.array(TopicSource).min(1),
  /**
   * Keys (`topicKeys`) of the channel's past videos and earlier suggestions:
   * a candidate with any of these keys is dropped before scoring.
   */
  exclude: z.array(z.string().min(1).max(600)).max(20_000),
  /** The channel's recent video titles, so the agent skips the same subjects. */
  pastTitles: z.array(z.string().min(1).max(120)).max(200),
  agentOrder: z.array(AgentId).min(1),
  /** The day the list is for (YYYY-MM-DD). */
  date: z.iso.date(),
  /** What to mark (#399); absent from a Studio before that. */
  check: MarkRequest.optional(),
  /** Most topics to return (V15-02); absent: `MAX_TREND_TOPICS`. A worker before that refuses it. */
  resultLimit: z.number().int().min(1).max(MAX_TREND_TOPICS).optional(),
});
export type TrendScanInput = z.infer<typeof TrendScanInput>;

/** One item fetched from a source, before scoring. */
export const TrendCandidate = z.strictObject({
  source: TopicSource,
  title: z.string().min(1).max(300),
  url: HttpUrl,
  summary: z.string().max(500),
  /** How much attention it gets, in words, e.g. "412 points, 230 comments on Hacker News". */
  signal: z.string().max(120),
  publishedAt: z.iso.datetime().nullable(),
});
export type TrendCandidate = z.infer<typeof TrendCandidate>;

/** The version of the scoring: its criteria and weights. */
export const TOPIC_SCORE_VERSION = 1;

/** Percent of the total each criterion counts for; together 100. */
export const TOPIC_SCORE_WEIGHTS = {
  relevance: 40,
  momentum: 30,
  shortVideo: 20,
  verifiability: 10,
} as const;

const Criterion = z.strictObject({
  score: z.number().int().min(0).max(100),
  explanation: z.string().min(1).max(300),
});

/** What the scoring agent judges; the total is never its to give. */
export const TopicCriteria = z.strictObject({
  /** Fit with the channel. */
  relevance: Criterion,
  /** Attention it gets now. */
  momentum: Criterion,
  /** How well it can be told in a short video. */
  shortVideo: Criterion,
  /** Whether its facts can be checked on public pages. */
  verifiability: Criterion,
});
export type TopicCriteria = z.infer<typeof TopicCriteria>;

/** The weighted total in hundredths of a point (0–10000), without rounding. */
export function weightedPoints(criteria: TopicCriteria): number {
  return (Object.keys(TOPIC_SCORE_WEIGHTS) as (keyof TopicCriteria)[]).reduce(
    (sum, name) => sum + TOPIC_SCORE_WEIGHTS[name] * criteria[name].score,
    0,
  );
}

/** The topic's score: the weighted total, rounded to a whole number (halves up). */
export function weightedScore(criteria: TopicCriteria): number {
  return Math.round(weightedPoints(criteria) / 100);
}

/** How a score came about. */
export const TopicScoring = z.strictObject({
  version: z.literal(TOPIC_SCORE_VERSION),
  criteria: TopicCriteria,
  /** The agent that judged the criteria, where known. */
  agent: AgentId.optional(),
});
export type TopicScoring = z.infer<typeof TopicScoring>;

export const TrendTopic = TrendCandidate.omit({ summary: true }).extend({
  /** The source's own summary, unchanged; absent on older records. */
  summary: TrendCandidate.shape.summary.optional(),
  /** Absent on records scored before the criteria. */
  scoring: TopicScoring.optional(),
  score: z.number().int().min(0).max(100),
  /** Why it suits the channel (for the owner). */
  why: z.string().min(1).max(300),
  /** The video's idea, in the channel's language. */
  angle: z.string().min(1).max(300),
  keys: z.array(z.string().min(1)).min(1),
  /** Only when the Studio asked. One that cannot be read counts as none. */
  mark: z.preprocess(
    (v) => (TopicMark.safeParse(v).success ? v : undefined),
    TopicMark.optional(),
  ),
});
export type TrendTopic = z.infer<typeof TrendTopic>;

export const TrendSourceReport = z.strictObject({
  source: TopicSource,
  status: z.enum(["ok", "failed", "skipped"]),
  /** Candidates it gave, after duplicates were dropped. */
  items: z.number().int().min(0),
  detail: z.string().max(300),
});
export type TrendSourceReport = z.infer<typeof TrendSourceReport>;

/** The `trend_scan` output: the day's topics, best first, and how each source went. */
export const TrendScanOutput = z.strictObject({
  topics: z
    .array(TrendTopic)
    .max(MAX_TREND_TOPICS)
    .refine(
      (ts) => ts.every((t, i) => i === 0 || ts[i - 1]!.score >= t.score),
      "topics must be sorted by score, best first",
    )
    .refine(
      (ts) =>
        ts.every(
          (t) => !t.scoring || t.score === weightedScore(t.scoring.criteria),
        ),
      "a topic's score must be the weighted total of its criteria",
    ),
  candidates: z.number().int().min(0),
  sources: z.array(TrendSourceReport),
  /** Of the texts the Studio asked about, those that got an answer. */
  marks: z.array(MarkedText).optional(),
});
export type TrendScanOutput = z.infer<typeof TrendScanOutput>;

/** Query parameters that only track where a click came from. */
const TRACKING = /^(utm_.*|ref|ref_src|source|fbclid|gclid|mc_cid|mc_eid)$/i;

/**
 * The key of a URL: host without `www.`, path without a trailing slash, the
 * query without tracking parameters (sorted), no scheme and no fragment. Two
 * links to the same page get the same key.
 */
export function urlKey(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const path = url.pathname.replace(/\/+$/, "");
  const params = [...url.searchParams]
    .filter(([name]) => !TRACKING.test(name))
    .sort(([a], [b]) => a.localeCompare(b));
  const query = new URLSearchParams(params).toString();
  return `url:${host}${path}${query ? `?${query}` : ""}`;
}

/**
 * The key of a title: lower case, accents removed, only letters and digits,
 * single spaces. Undefined when fewer than 3 words are left, since a short
 * title says too little to call two items the same.
 */
export function titleKey(title: string): string | undefined {
  const words = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  return words.length >= 3 ? `title:${words.join(" ")}` : undefined;
}

/** Every key an item is known by; it is a duplicate when any key was seen. */
export function topicKeys(item: { title: string; url?: string }): string[] {
  return [
    item.url === undefined ? undefined : urlKey(item.url),
    titleKey(item.title),
  ].filter((k): k is string => k !== undefined);
}

/**
 * What the scoring agent answers: indexes into the candidate list it was
 * given, never new items, so a topic is always something that was fetched.
 */
export function trendPicksFor(count: number) {
  return z.strictObject({
    picks: z
      .array(
        z.strictObject({
          candidate: z
            .number()
            .int()
            .min(0)
            .max(Math.max(count - 1, 0)),
          criteria: TopicCriteria,
          why: z.string().min(1).max(300),
          angle: z.string().min(1).max(300),
          mark: MarkAnswer,
        }),
      )
      .max(MAX_TREND_TOPICS)
      .refine(
        (ps) => new Set(ps.map((p) => p.candidate)).size === ps.length,
        "each candidate may be picked once",
      ),
    texts: TextAnswers,
  });
}
export type TrendPicks = z.infer<ReturnType<typeof trendPicksFor>>;

/** A scan's life: queued → running → done | failed; a usage limit pauses it. */
export const TrendScanStatus = z.enum([
  "queued",
  "running",
  "paused_usage_limit",
  "done",
  "failed",
]);
export type TrendScanStatus = z.infer<typeof TrendScanStatus>;

/** A topic the owner has not acted on, made a video from, or dismissed. */
export const TopicStatus = z.enum(["new", "used", "dismissed"]);
export type TopicStatus = z.infer<typeof TopicStatus>;

export const TrendScanSummary = z.strictObject({
  id: Id,
  channelId: Id,
  date: z.iso.date(),
  status: TrendScanStatus,
  /** Set once done. */
  candidates: z.number().int().min(0).nullable(),
  sources: z.array(TrendSourceReport).nullable(),
  failure: StepFailure.nullable(),
  createdAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable(),
});
export type TrendScanSummary = z.infer<typeof TrendScanSummary>;

/** A stored topic, as the Studio lists it. */
export const ChannelTopic = TrendTopic.omit({ keys: true, mark: true }).extend({
  id: Id,
  scanId: Id,
  rank: z.number().int().min(1),
  status: TopicStatus,
  videoId: Id.nullable(),
});
export type ChannelTopic = z.infer<typeof ChannelTopic>;

/**
 * `GET /api/channels/:id/topics`: the latest scan (it may still run) and the
 * topics of the latest finished one, best first.
 */
export const ChannelTopics = z.strictObject({
  latest: TrendScanSummary.nullable(),
  topics: z.array(ChannelTopic),
  /** The day of the scan the topics come from; null without one. */
  topicsDate: z.iso.date().nullable(),
});
export type ChannelTopics = z.infer<typeof ChannelTopics>;
