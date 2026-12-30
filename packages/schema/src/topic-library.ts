import { z } from "zod";
import { SelectionState } from "./autopilot/selection.js";
import { TopicSource } from "./channel.js";
import {
  AgentId,
  Id,
  Platform,
  StepKind,
  StepStatus,
  VideoStatus,
} from "./common.js";
import { StepFailure } from "./steps.js";
import { TopicMark } from "./topic-mark.js";
import { TopicScoring, TrendSourceReport, TrendScanStatus } from "./trends.js";

// The topic library (V15-07): every topic of one or all channels, and one
// topic with its whole story. Read only.

/**
 * Each topic is in exactly one: `used` and `dismissed` by its status; of the
 * others, `selected` when a posting hour holds it, `new` when it is of its
 * channel's latest successful search, else `previous`.
 */
export const TopicTab = z.enum([
  "new",
  "previous",
  "selected",
  "used",
  "dismissed",
]);
export type TopicTab = z.infer<typeof TopicTab>;

export const SelectionStatus = SelectionState;
export type SelectionStatus = SelectionState;

export const Selector = z.enum(["owner", "autopilot"]);
export type Selector = z.infer<typeof Selector>;

export const TopicGroupBy = z.enum([
  "day",
  "week",
  "month",
  "channel",
  "source",
  "status",
  "selector",
  "none",
]);
export type TopicGroupBy = z.infer<typeof TopicGroupBy>;

const Score = z.coerce.number().int().min(0).max(100);
const SourceType = z.enum(
  TopicSource.options.map((o) => o.shape.type.value) as [
    TopicSource["type"],
    ...TopicSource["type"][],
  ],
);

/**
 * `GET /api/topic-library`. Without `channelId` all channels, without `tab` all
 * five. A topic's day, which `from` and `to` bound and the date groups use, is
 * on its channel's posting clock: `selected` the posting hour's, `used` the
 * day its video was made, `dismissed` the day of that, `new` and `previous`
 * the day of the search.
 */
export const TopicLibraryQuery = z
  .strictObject({
    channelId: Id.optional(),
    tab: TopicTab.optional(),
    q: z.string().trim().max(100).optional(),
    source: SourceType.optional(),
    selector: Selector.optional(),
    eligibility: z.enum(["eligible", "ineligible"]).optional(),
    selectionStatus: SelectionStatus.optional(),
    videoStatus: VideoStatus.optional(),
    minScore: Score.optional(),
    maxScore: Score.optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    group: TopicGroupBy.default("none"),
    /** `updated`: the latest entry of its history, else when it was found. */
    /** `day` with `tab=selected` is by the planned instant. */
    sort: z
      .enum(["found", "updated", "day", "score", "title"])
      .default("found"),
    order: z.enum(["asc", "desc"]).default("desc"),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    /** The `next` of the page before, with the same `group`, `sort` and `order`. */
    cursor: z.string().max(2000).optional(),
  })
  .refine((q) => (q.minScore ?? 0) <= (q.maxScore ?? 100), {
    message: "minScore is above maxScore",
    path: ["minScore"],
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    message: "from is after to",
    path: ["from"],
  });
export type TopicLibraryQuery = z.infer<typeof TopicLibraryQuery>;

export const TopicLibraryItem = z.strictObject({
  id: Id,
  channelId: Id,
  channelName: z.string(),
  title: z.string(),
  url: z.string(),
  source: TopicSource,
  score: z.number().int(),
  why: z.string(),
  angle: z.string(),
  /** How much attention it got, as its source said it. */
  signal: z.string(),
  tab: TopicTab,
  day: z.iso.date(),
  /**
   * What `day` is the day of. `discovery`: a used or dismissed topic whose
   * video or dismissal has no record, so `day` is when it was found. Show it
   * as that, never as the day it was made or dismissed.
   */
  daySource: z.enum(["selection", "video", "dismissal", "search", "discovery"]),
  foundAt: z.iso.datetime(),
  /** The latest entry of its history; `foundAt` without one. */
  updatedAt: z.iso.datetime(),
  /** New, and fresh, chosen by the owner or asked about, and not `removed`: the Autopilot may still make it. */
  eligible: z.boolean(),
  /**
   * New and fresh, but the owner took it out of the plan: the Autopilot does
   * not take it by itself. The owner can schedule it, which ends this.
   */
  removed: z.boolean(),
  /** Only in `selected`: the next posting hour that holds it. */
  selection: z
    .strictObject({
      status: SelectionStatus,
      actor: Selector,
      hour: z.iso.datetime(),
    })
    .nullable(),
  /** Who selected it, of a `selected` or `used` one; null where not known. */
  selector: Selector.nullable(),
  video: z
    .strictObject({ id: Id, title: z.string(), status: VideoStatus })
    .nullable(),
  /** The key of its group, one of `groups`; empty without grouping. */
  group: z.string(),
});
export type TopicLibraryItem = z.infer<typeof TopicLibraryItem>;

export const TopicLibraryPage = z.strictObject({
  items: z.array(TopicLibraryItem),
  /** Per tab, under every filter but `tab`. */
  counts: z.record(TopicTab, z.number().int().min(0)),
  /** All matches of this query, and its groups in their order. */
  total: z.number().int().min(0),
  groups: z.array(
    z.strictObject({
      key: z.string(),
      /** The channel's name; else the key. */
      label: z.string(),
      count: z.number().int().min(1),
    }),
  ),
  next: z.string().nullable(),
});
export type TopicLibraryPage = z.infer<typeof TopicLibraryPage>;

const Time = z.iso.datetime().nullable();
const Before = z.coerce.number().int().min(1).optional();

/** What `GET /api/channels/:id/topics/:topicId` takes, to read on past the caps. */
export const TopicDetailQuery = z.strictObject({
  /** `timelineNext` of the answer before. */
  timelineBefore: Before,
  timelineLimit: z.coerce.number().int().min(1).max(1000).default(1000),
  /** `decisionsNext` of the answer before. */
  decisionsBefore: Before,
  decisionsLimit: z.coerce.number().int().min(1).max(200).default(200),
});
export type TopicDetailQuery = z.infer<typeof TopicDetailQuery>;

/** `GET /api/channels/:id/topics/:topicId`: also of an archived topic. */
export const TopicDetail = z.strictObject({
  topic: TopicLibraryItem.omit({ group: true }),
  /** No longer in any list: older than the channel keeps topics. */
  archived: z.boolean(),
  evidence: z.strictObject({
    rank: z.number().int(),
    signal: z.string(),
    publishedAt: Time,
    summary: z.string().nullable(),
    scoring: TopicScoring.nullable(),
  }),
  /** Sensitive or not, and its subject (#399); null: it was not checked. */
  mark: TopicMark.nullable(),
  /** Who scored it; null where neither the scoring nor the history says. */
  scoredBy: AgentId.nullable(),
  /** The channel's two windows, counted from `topic.foundAt`, and its posting clock. */
  channel: z.strictObject({
    eligibleDays: z.number().int(),
    retentionDays: z.number().int(),
    timeZone: z.string(),
  }),
  scan: z.strictObject({
    id: Id,
    date: z.iso.date(),
    status: TrendScanStatus,
    completedAt: Time,
    candidates: z.number().int().nullable(),
    sources: z.array(TrendSourceReport).nullable(),
  }),
  /** Newest first, at most `timelineLimit`. */
  timeline: z.array(
    z.strictObject({
      id: z.number().int(),
      at: z.iso.datetime(),
      kind: z.string(),
      actor: z.string(),
      agent: z.string().nullable(),
      videoId: Id.nullable(),
      data: z.record(z.string(), z.unknown()),
    }),
  ),
  /** Where older entries begin; null when there are none. */
  timelineNext: z.number().int().nullable(),
  /** The Autopilot's lines that name it, newest first, at most `decisionsLimit`. */
  decisions: z.array(
    z.strictObject({
      id: z.number().int(),
      at: z.iso.datetime(),
      hour: Time,
      kind: z.string(),
      videoId: Id.nullable(),
      /** As stored; `sayDecision` puts it in words. */
      details: z.unknown(),
    }),
  ),
  decisionsNext: z.number().int().nullable(),
  /** The videos made from it that still exist, and their posts. */
  videos: z.array(
    z.strictObject({
      id: Id,
      title: z.string(),
      status: VideoStatus,
      createdAt: z.iso.datetime(),
      startAt: Time,
      /** The latest version of each step it has. */
      steps: z.array(
        z.strictObject({
          kind: StepKind,
          version: z.number().int(),
          status: StepStatus,
          stale: z.boolean(),
          failure: StepFailure.nullable(),
          updatedAt: z.iso.datetime(),
        }),
      ),
      posts: z.array(
        z.strictObject({
          platform: Platform,
          state: z.string(),
          plannedAt: z.iso.datetime(),
          postedAt: Time,
          link: z.string().nullable(),
          problem: z.string().nullable(),
        }),
      ),
    }),
  ),
  /** Videos made from it that are deleted, as far as the history knows them. */
  deletedVideos: z.array(
    z.strictObject({ id: Id, createdAt: Time, deletedAt: Time }),
  ),
});
export type TopicDetail = z.infer<typeof TopicDetail>;
