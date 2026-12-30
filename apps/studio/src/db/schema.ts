// Data model (TRD §5). Enum values come from @media/schema, so the API types
// and the database cannot drift apart. Change a table here, then run
// `npm run db:generate -w @media/studio` and commit the new migration.
import {
  ASSET_KINDS,
  STEP_KINDS,
  MAX_DRAWINGS,
  Language,
  LibraryItemKind,
  LibraryScope,
  StepStatus,
  TopicStatus,
  TrendScanStatus,
  TtlClass,
  VideoStatus,
  DEFAULT_POSTING,
  type AiLimits,
  type AccountState,
  type Actor,
  type AgentId,
  type BlindVote,
  type BrandKit,
  type ChannelAvatar,
  type CommentContext,
  type EventData,
  type EventType,
  type JobKind,
  type StoryboardOutput,
  type JobPhase,
  type Mode as ModeT,
  type Pace,
  type Platform,
  type PostingHour,
  type PostingPlatform,
  type PostingSettings,
  type NumbersProblem,
  type PostNumbers,
  type PostProblem,
  type PostState,
  type PostStoryLine,
  type ReferenceMeasures,
  type SampleQuality,
  type StepFailure,
  type StoredMark,
  type StepKind as StepKindT,
  type StyleGuide,
  type StyleJobInput,
  type StyleRun,
  type StyleRunStatus,
  type TopicInput,
  type ChangedChoices,
  type TopicScoring,
  type TopicSource,
  type TrendScanInput,
  type TrendSourceReport,
  type VoiceConfig,
  type VoiceTakeStatus,
  type VoiceTestOutput,
} from "@media/schema";
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { Doing, Remote } from "../domain/sending.js";
import type { Card } from "../notify/telegram.js";
import type { TopicHistoryData, TopicHistoryKind } from "../trends/history.js";

/** Zod 4 types `.options` as a plain array; pgEnum needs a non-empty tuple. */
const values = <T extends string>(e: { options: readonly T[] }) =>
  e.options as [T, ...T[]];

// V12-99: the step's kind and its files' kind come with the switch; rows that have them are read before.
export const languageEnum = pgEnum("language", values(Language));
export const stepKindEnum = pgEnum(
  "step_kind",
  values({ options: STEP_KINDS }),
);
export const stepStatusEnum = pgEnum("step_status", values(StepStatus));
export const videoStatusEnum = pgEnum("video_status", values(VideoStatus));
export const libraryScopeEnum = pgEnum("library_scope", values(LibraryScope));
export const libraryItemKindEnum = pgEnum(
  "library_item_kind",
  values(LibraryItemKind),
);
export const assetKindEnum = pgEnum(
  "asset_kind",
  values({ options: ASSET_KINDS }),
);
export const ttlClassEnum = pgEnum("ttl_class", values(TtlClass));
export const trendScanStatusEnum = pgEnum(
  "trend_scan_status",
  values(TrendScanStatus),
);
export const topicStatusEnum = pgEnum("topic_status", values(TopicStatus));

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** One row (id = 1): what applies to the whole Studio (TRD §9). */
export const settings = pgTable(
  "settings",
  {
    id: smallint("id").primaryKey().default(1),
    /**
     * Not used since V14-8: Autopilot replaced this switch, and migration 0044
     * left it off. The version before still reads it, so it goes in a later
     * release (ADR-M30).
     */
    globalAuto: boolean("global_auto").notNull().default(false),
    ttl: jsonb("ttl")
      .$type<{ "14d": number; "60d": number }>()
      .notNull()
      .default({ "14d": 14, "60d": 60 }),
    telegramChatRef: text("telegram_chat_ref"),
    postReminders: boolean("post_reminders").notNull().default(true),
    /** The one Stop for everything: no channel posts by itself (FR-PO-5). */
    postingStopped: boolean("posting_stopped").notNull().default(false),
    /**
     * The one Stop, for searching, making and posting (FR-AP-3, ADR-M25); null:
     * not stopped. It always stops posting too: the check below.
     */
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
    /** While stopped: posting was stopped on its own too, and stays so afterwards. */
    postingStoppedAlone: boolean("posting_stopped_alone")
      .notNull()
      .default(false),
    /** When the last Stop ended: a post whose hour passed before it asks the owner. */
    wentOnAt: timestamp("went_on_at", { withTimezone: true }),
    /** Only what the owner changed (FR-PL-11). */
    agents: jsonb("agents").$type<ChangedChoices>().notNull().default({}),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("settings_single_row", sql`${t.id} = 1`),
    check(
      "settings_stop_stops_posting",
      sql`${t.stoppedAt} is null or ${t.postingStopped}`,
    ),
  ],
);

/** A voice the owner saved (PRD FR-VO-8). */
export const voice = pgTable("voice", {
  id: id(),
  name: text("name").notNull().unique(),
  language: languageEnum("language").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** One version of a voice; a version never changes, a better take is a new one. */
export const voiceVersion = pgTable(
  "voice_version",
  {
    id: id(),
    voiceId: uuid("voice_id")
      .notNull()
      .references(() => voice.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    config: jsonb("config").$type<VoiceConfig>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("voice_version_identity").on(t.voiceId, t.version),
    check("voice_version_positive", sql`${t.version} >= 1`),
  ],
);

export const channel = pgTable("channel", {
  id: id(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  language: languageEnum("language").notNull(),
  platforms: text("platforms").array().$type<Platform[]>().notNull(),
  brandKit: jsonb("brand_kit").$type<BrandKit>().notNull(),
  styleMd: text("style_md").notNull().default(""),
  ctaKeyword: text("cta_keyword").notNull(),
  voice: jsonb("voice").$type<VoiceConfig>().notNull(),
  /** The saved version `voice` is a copy of; null for a voice of its own. */
  voiceVersionId: uuid("voice_version_id").references(() => voiceVersion.id, {
    onDelete: "restrict",
  }),
  /** A copy of the approved version in use (`avatar_version`); null: none. */
  avatar: jsonb("avatar").$type<ChannelAvatar | null>(),
  agentOrder: text("agent_order").array().$type<AgentId[]>().notNull(),
  defaultModes: jsonb("default_modes")
    .$type<Partial<Record<StepKindT, ModeT>>>()
    .notNull()
    .default({}),
  topicSources: jsonb("topic_sources")
    .$type<TopicSource[]>()
    .notNull()
    .default([]),
  topicBrief: text("topic_brief").notNull().default(""),
  drawingsPerVideo: integer("drawings_per_video")
    .notNull()
    .default(MAX_DRAWINGS),
  /** Of the sample workspace (FR-UI-7): no job ever starts for it. */
  sample: boolean("sample").notNull().default(false),
  // Separate from the logo. Owner includes an explicit choice of letters.
  pictureAssetId: uuid("picture_asset_id"),
  pictureSource: text("picture_source").$type<PostingPlatform | "owner">(),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  /**
   * V12-93: its deletion has begun, so part of it may be gone. Always archived
   * too, which is what stops new work; nothing takes it back.
   */
  deletingAt: timestamp("deleting_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** A version of a channel's avatar (PRD FR-AV-3); it never changes. */
export const avatarVersion = pgTable(
  "avatar_version",
  {
    id: id(),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channel.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    avatar: jsonb("avatar").$type<ChannelAvatar>().notNull(),
    /** When the owner approved it last: `channel.avatar` is a copy of the latest. */
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    unique("avatar_version_identity").on(t.channelId, t.version),
    check("avatar_version_positive", sql`${t.version} >= 1`),
  ],
);

export const asset = pgTable(
  "asset",
  {
    id: id(),
    kind: assetKindEnum("kind").notNull(),
    objectKey: text("object_key").notNull().unique(),
    ttlClass: ttlClassEnum("ttl_class").notNull(),
    bytes: bigint("bytes", { mode: "number" }).notNull(),
    sha256: text("sha256").notNull(),
    mime: text("mime").notNull(),
    /** Set once the Studio has HEAD-checked the object (TRD §4.2). */
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** Kept past its days by the Studio, not by the owner: its video is still to be posted. */
    keptForPost: boolean("kept_for_post").notNull().default(false),
    videoId: uuid("video_id").references(() => video.id, {
      onDelete: "set null",
    }),
    channelId: uuid("channel_id").references(() => channel.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
  },
  (t) => [
    index("asset_expires_at_idx").on(t.expiresAt),
    index("asset_video_id_idx").on(t.videoId),
    check("asset_bytes_positive", sql`${t.bytes} > 0`),
    check(
      "asset_keep_never_expires",
      sql`${t.ttlClass} <> 'keep' OR ${t.expiresAt} IS NULL`,
    ),
  ],
);

export const libraryItem = pgTable(
  "library_item",
  {
    id: id(),
    scope: libraryScopeEnum("scope").notNull(),
    channelId: uuid("channel_id").references(() => channel.id, {
      onDelete: "cascade",
    }),
    kind: libraryItemKindEnum("kind").notNull(),
    key: text("key").notNull(),
    version: integer("version").notNull(),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    assetId: uuid("asset_id").references(() => asset.id, {
      onDelete: "restrict",
    }),
    licence: text("licence").notNull(),
    source: text("source").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("library_item_identity")
      .on(t.scope, t.channelId, t.kind, t.key, t.version)
      .nullsNotDistinct(),
    check("library_item_version_positive", sql`${t.version} >= 1`),
    check(
      "library_item_scope_channel",
      sql`(${t.scope} = 'global' AND ${t.channelId} IS NULL) OR (${t.scope} = 'channel' AND ${t.channelId} IS NOT NULL)`,
    ),
  ],
);

export const video = pgTable(
  "video",
  {
    id: id(),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channel.id, { onDelete: "restrict" }),
    title: text("title").notNull(),
    topic: jsonb("topic").$type<TopicInput>().notNull(),
    status: videoStatusEnum("status").notNull().default("in_progress"),
    /** The owner's own mode per step (FR-PL-4), whether it has started or not. */
    modes: jsonb("modes")
      .$type<Partial<Record<StepKindT, ModeT>>>()
      .notNull()
      .default({}),
    /** A voice for this video only (FR-VO-11); null: the channel's. */
    voice: jsonb("voice").$type<VoiceConfig>(),
    /** The saved version `voice` is a copy of; null for an AI voice, or once it is deleted. */
    voiceVersionId: uuid("voice_version_id").references(() => voiceVersion.id, {
      onDelete: "set null",
    }),
    /** The hour it was set to start at (FR-PL-12); null for a video made the usual way. */
    startAt: timestamp("start_at", { withTimezone: true }),
    /** When such a video started; null: it still waits for its hour. */
    startedAt: timestamp("started_at", { withTimezone: true }),
    /** When the owner last started something of it by hand: an earlier Stop does not hold it. */
    byHandAt: timestamp("by_hand_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("video_channel_id_idx").on(t.channelId, t.createdAt)],
);

/** A valid plan, the scenes still to be drawn, and the agent that planned. */
export interface SavedDraft {
  output: StoryboardOutput;
  toDraw: string[];
  agent: AgentId | null;
}

export const step = pgTable(
  "step",
  {
    id: id(),
    videoId: uuid("video_id")
      .notNull()
      .references(() => video.id, { onDelete: "cascade" }),
    kind: stepKindEnum("kind").notNull(),
    version: integer("version").notNull(),
    status: stepStatusEnum("status").notNull().default("pending"),
    input: jsonb("input").notNull().default({}),
    output: jsonb("output"),
    /** A storyboard whose drawings are being made (V12-62): `output` comes with the last one. */
    draft: jsonb("draft").$type<SavedDraft>(),
    comment: text("comment"),
    rationale: text("rationale"),
    stale: boolean("stale").notNull().default(false),
    /** A stale version that was approved: kept if nothing it uses changed (FR-PL-6). */
    keepable: boolean("keepable").notNull().default(false),
    /** Why the last attempt failed; cleared when a result is accepted. */
    failure: jsonb("failure").$type<StepFailure>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("step_identity").on(t.videoId, t.kind, t.version),
    check("step_version_positive", sql`${t.version} >= 1`),
  ],
);

/** The owner's comment at a time of the preview or the final (PRD FR-PL-9). */
export const videoComment = pgTable(
  "video_comment",
  {
    id: id(),
    videoId: uuid("video_id")
      .notNull()
      .references(() => video.id, { onDelete: "cascade" }),
    /** The version it was left on. */
    stepId: uuid("step_id")
      .notNull()
      .references(() => step.id, { onDelete: "cascade" }),
    atMs: integer("at_ms").notNull(),
    text: text("text").notNull(),
    /** What was shown and said there, for the agent (`revisionComment`). */
    context: jsonb("context").$type<CommentContext>().notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("video_comment_video_idx").on(t.videoId, t.atMs),
    check("video_comment_at_positive", sql`${t.atMs} >= 0`),
  ],
);

/** One trend scan of a channel (PRD FR-TP-2, TRD §7 `trend_scan`); the daily one and on-demand ones. */
export const trendScan = pgTable(
  "trend_scan",
  {
    id: id(),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channel.id, { onDelete: "cascade" }),
    /** The day the list is for (UTC). */
    date: date("date", { mode: "string" }).notNull(),
    status: trendScanStatusEnum("status").notNull().default("queued"),
    input: jsonb("input").$type<TrendScanInput>().notNull(),
    candidates: integer("candidates"),
    sources: jsonb("sources").$type<TrendSourceReport[]>(),
    failure: jsonb("failure").$type<StepFailure>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [index("trend_scan_channel_idx").on(t.channelId, t.createdAt)],
);

/** A scored topic of a finished scan; the owner makes a video from it or dismisses it. */
export const trendTopic = pgTable(
  "trend_topic",
  {
    id: id(),
    scanId: uuid("scan_id")
      .notNull()
      .references(() => trendScan.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channel.id, { onDelete: "cascade" }),
    rank: integer("rank").notNull(),
    title: text("title").notNull(),
    url: text("url").notNull(),
    source: jsonb("source").$type<TopicSource>().notNull(),
    signal: text("signal").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    score: smallint("score").notNull(),
    why: text("why").notNull(),
    angle: text("angle").notNull(),
    /** `topicKeys` of the item: later scans of the channel skip it. */
    keys: text("keys").array().notNull(),
    /** The source's own summary, unchanged; null on older records. */
    summary: text("summary"),
    /** How the score came about; null on records scored before the criteria. */
    scoring: jsonb("scoring").$type<TopicScoring>(),
    /** Sensitive or not, and its subject (#399); null: not checked. Read with `readMark`. */
    mark: jsonb("mark").$type<StoredMark>(),
    status: topicStatusEnum("status").notNull().default("new"),
    videoId: uuid("video_id").references(() => video.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
  },
  (t) => [
    unique("trend_topic_rank").on(t.scanId, t.rank),
    index("trend_topic_channel_idx").on(t.channelId, t.createdAt),
    index("trend_topic_video_idx").on(t.videoId),
    check("trend_topic_score_range", sql`${t.score} BETWEEN 0 AND 100`),
  ],
);

/**
 * What happened to a topic and its video, when and who did it (V15-04). Unlike
 * `event`, it stays when the video is deleted: `video_id` has no foreign key.
 * It goes with its channel. Written and read through `trends/history.ts`.
 */
export const topicHistory = pgTable(
  "topic_history",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channel.id, { onDelete: "cascade" }),
    topicId: uuid("topic_id")
      .notNull()
      .references(() => trendTopic.id, { onDelete: "cascade" }),
    videoId: uuid("video_id"),
    /** Text: a new kind needs no migration. */
    kind: text("kind").$type<TopicHistoryKind>().notNull(),
    actor: text("actor").$type<Actor>().notNull(),
    agent: text("agent").$type<AgentId>(),
    data: jsonb("data").$type<TopicHistoryData>().notNull().default({}),
  },
  (t) => [
    index("topic_history_channel_idx").on(t.channelId, t.at, t.id),
    index("topic_history_topic_idx").on(t.topicId, t.at, t.id),
    index("topic_history_video_idx").on(t.videoId, t.at, t.id),
  ],
);

/** How a channel searches for topics (V15-01); no row: the Studio's daily schedule and `DEFAULT_DISCOVERY`. */
export const channelDiscovery = pgTable(
  "channel_discovery",
  {
    channelId: uuid("channel_id")
      .primaryKey()
      .references(() => channel.id, { onDelete: "cascade" }),
    /** Follow the Studio's schedule; `dailyScan` and `scanTime` are then kept for later. */
    studioSchedule: boolean("studio_schedule").notNull().default(false),
    dailyScan: boolean("daily_scan").notNull(),
    /** HH:MM in the channel's posting zone, which `channel_posting` holds. */
    scanTime: text("scan_time").notNull(),
    resultLimit: smallint("result_limit").notNull(),
    eligibleDays: smallint("eligible_days").notNull(),
    retentionDays: smallint("retention_days").notNull(),
    waitForSearch: boolean("wait_for_search").notNull(),
    olderFallback: boolean("older_fallback").notNull(),
    lockConfirmed: boolean("lock_confirmed").notNull(),
  },
  (t) => [
    check(
      "channel_discovery_result_limit",
      sql`${t.resultLimit} between 1 and 10`,
    ),
    check(
      "channel_discovery_days",
      sql`${t.eligibleDays} between 1 and ${t.retentionDays} and ${t.retentionDays} <= 365`,
    ),
  ],
);

/** What the Voice Lab knows of a recording of the owner's voice (PRD FR-VO-6). */
export const voiceSample = pgTable("voice_sample", {
  assetId: uuid("asset_id")
    .primaryKey()
    .references(() => asset.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  durationMs: integer("duration_ms").notNull(),
  quality: text("quality").$type<SampleQuality>().notNull(),
});

/**
 * A blind listening test (PRD FR-VO-9). `a` is the entry that round plays as
 * A: only the server knows it until `finished_at`.
 */
export const blindTest = pgTable("blind_test", {
  id: id(),
  language: languageEnum("language").notNull(),
  entries: jsonb("entries")
    .$type<{ name: string; voice: VoiceConfig; versionId: string | null }[]>()
    .notNull(),
  rounds: jsonb("rounds")
    .$type<{ text: string; vote: BlindVote | null; a: 0 | 1 }[]>()
    .notNull(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  createdAt: createdAt(),
});

/**
 * A test take of the Voice Lab (PRD FR-VO-7, TRD §7 `voice_test`). It goes
 * with its audio, whose TTL is 14 days.
 */
export const voiceTake = pgTable(
  "voice_take",
  {
    id: id(),
    voiceId: uuid("voice_id").references(() => voice.id, {
      onDelete: "set null",
    }),
    /** The blind test it was made for, with its place there: never listed as a take. */
    blindTestId: uuid("blind_test_id").references(() => blindTest.id, {
      onDelete: "cascade",
    }),
    round: smallint("round"),
    entry: smallint("entry"),
    language: languageEnum("language").notNull(),
    text: text("text").notNull(),
    config: jsonb("config").$type<VoiceConfig>().notNull(),
    pace: jsonb("pace").$type<Pace>().notNull(),
    status: text("status").$type<VoiceTakeStatus>().notNull().default("queued"),
    output: jsonb("output").$type<VoiceTestOutput>(),
    failure: jsonb("failure").$type<StepFailure>(),
    /** SHA-256 of `speechKey`: takes that share it share their speech. */
    speechKey: text("speech_key").notNull(),
    audioAssetId: uuid("audio_asset_id").references(() => asset.id, {
      onDelete: "cascade",
    }),
    speechAssetId: uuid("speech_asset_id").references(() => asset.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("voice_take_created_idx").on(t.createdAt),
    index("voice_take_speech_idx").on(t.speechKey),
    index("voice_take_blind_test_idx").on(t.blindTestId),
  ],
);

/** What the Studio knows of a reference video (PRD FR-CH-5); it expires with its asset. */
export const channelReference = pgTable(
  "channel_reference",
  {
    assetId: uuid("asset_id")
      .primaryKey()
      .references(() => asset.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channel.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    measures: jsonb("measures").$type<ReferenceMeasures>(),
    createdAt: createdAt(),
  },
  (t) => [index("channel_reference_channel_idx").on(t.channelId, t.createdAt)],
);

/**
 * A STYLE.md written from a channel's references (PRD FR-CH-5, TRD §7
 * `style`). The channel uses it once `decision` is `used`.
 */
export const styleRun = pgTable(
  "style_run",
  {
    id: id(),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channel.id, { onDelete: "cascade" }),
    status: text("status").$type<StyleRunStatus>().notNull().default("queued"),
    input: jsonb("input").$type<StyleJobInput>().notNull(),
    guide: jsonb("guide").$type<StyleGuide>(),
    failure: jsonb("failure").$type<StepFailure>(),
    decision: text("decision").$type<StyleRun["decision"]>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("style_run_channel_idx").on(t.channelId, t.createdAt)],
);

/**
 * An account a channel posts to (FR-PO-1): one per platform. `sealed` is its
 * access, encrypted for this very row (FR-PO-2): only `posting/accounts.ts`
 * reads it.
 */
export const account = pgTable(
  "account",
  {
    id: id(),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channel.id, { onDelete: "cascade" }),
    platform: text("platform").$type<PostingPlatform>().notNull(),
    /** The platform's id of it. */
    externalId: text("external_id").notNull(),
    name: text("name").notNull(),
    pictureAssetId: uuid("picture_asset_id"),
    sealed: text("sealed").notNull(),
    /** When its access ends; null: not by itself. */
    endsAt: timestamp("ends_at", { withTimezone: true }),
    state: text("state").$type<AccountState>().notNull().default("connected"),
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull(),
    /** The owner is disconnecting it: nothing more goes there. A cut in between ends by itself. */
    closingAt: timestamp("closing_at", { withTimezone: true }),
    /** When the platform last said that it is good. */
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
    /** When its followers are asked for again; null: now (FR-ST-1). */
    followersNextAt: timestamp("followers_next_at", { withTimezone: true }),
    /** Until when no numbers are asked for: the platform limits the calls. */
    numbersAfter: timestamp("numbers_after", { withTimezone: true }),
  },
  (t) => [unique("account_channel_platform").on(t.channelId, t.platform)],
);

/** How a channel posts (FR-PO-3 to FR-PO-7); no row: `DEFAULT_POSTING`. */
export const channelPosting = pgTable(
  "channel_posting",
  {
    channelId: uuid("channel_id")
      .primaryKey()
      .references(() => channel.id, { onDelete: "cascade" }),
    hours: jsonb("hours").$type<PostingHour[]>().notNull().default([]),
    timeZone: text("time_zone").notNull().default(DEFAULT_POSTING.timeZone),
    before: text("before")
      .$type<PostingSettings["before"]>()
      .notNull()
      .default(DEFAULT_POSTING.before),
    noticeHours: smallint("notice_hours")
      .notNull()
      .default(DEFAULT_POSTING.noticeHours),
    lateHours: smallint("late_hours")
      .notNull()
      .default(DEFAULT_POSTING.lateHours),
    aiLabel: boolean("ai_label").notNull().default(DEFAULT_POSTING.aiLabel),
    paused: boolean("paused").notNull().default(DEFAULT_POSTING.paused),
    /** The Stop for this channel only, as the three columns of `settings`. */
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
    pausedAlone: boolean("paused_alone").notNull().default(false),
    wentOnAt: timestamp("went_on_at", { withTimezone: true }),
  },
  (t) => [
    check(
      "channel_posting_stop_pauses",
      sql`${t.stoppedAt} is null or ${t.paused}`,
    ),
  ],
);

/** When the Studio last looked at what is to be posted (FR-PO-7). One row. */
export const postingRun = pgTable(
  "posting_run",
  {
    id: smallint("id").primaryKey().default(1),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
    /** It was asleep or off, and an hour passed meanwhile; until the owner has seen it. */
    awayFrom: timestamp("away_from", { withTimezone: true }),
    awayTo: timestamp("away_to", { withTimezone: true }),
    /** When Telegram was last asked for answers: how long one can have waited (FR-NT-3). */
    heardAt: timestamp("heard_at", { withTimezone: true }),
    /** Since when each platform gives no answer. */
    silent: jsonb("silent")
      .$type<Partial<Record<PostingPlatform, string>>>()
      .notNull()
      .default({}),
  },
  (t) => [check("posting_run_single_row", sql`${t.id} = 1`)],
);

/**
 * A video on one platform, by hand or by the Studio (FR-CA-1). `noticed_at`:
 * its time came and the Studio says so (FR-NT-2); `reminded_at`: Telegram
 * said so too, or was not asked to (FR-CA-2). Both start again when it moves.
 */
export const post = pgTable(
  "post",
  {
    videoId: uuid("video_id")
      .notNull()
      .references(() => video.id, { onDelete: "cascade" }),
    platform: text("platform").$type<Platform>().notNull(),
    plannedAt: timestamp("planned_at", { withTimezone: true }).notNull(),
    noticedAt: timestamp("noticed_at", { withTimezone: true }),
    remindedAt: timestamp("reminded_at", { withTimezone: true }),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    link: text("link"),
    /** Its video's channel, on what the Studio plans: for `post_hour_once`. */
    channelId: uuid("channel_id"),
    /** `hand`: the owner posts it. Once `posted_at` is set, it says nothing more. */
    state: text("state").$type<PostState>().notNull().default("hand"),
    /** The owner's yes, where the channel waits for one. */
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    /** The platform's id of it: to look whether it is online, and for its numbers. */
    remoteRef: text("remote_ref"),
    /** The address the worker sends the film to, sealed: whoever has it can upload. */
    sealedUpload: text("sealed_upload"),
    /** How often it was sent and refused. */
    tries: smallint("tries").notNull().default(0),
    /** Not before: a limit of the platform is waited for. */
    retryAt: timestamp("retry_at", { withTimezone: true }),
    /** What the platform has of it now: `Remote` in `domain/sending.ts`. Null: nothing. */
    remote: text("remote").$type<Remote>(),
    /** The call to the platform whose answer is not known yet, written before it is made. */
    doing: text("doing").$type<Doing>(),
    calledAt: timestamp("called_at", { withTimezone: true }),
    /** One run at a time: until when, and which. An answer of another one counts for nothing. */
    busyUntil: timestamp("busy_until", { withTimezone: true }),
    busyKey: uuid("busy_key"),
    /** The hour at which the platform publishes it by itself. */
    remoteAt: timestamp("remote_at", { withTimezone: true }),
    /** A hash of the texts the platform has. */
    remoteTexts: text("remote_texts"),
    /** When the platform last said how it is. */
    lookedAt: timestamp("looked_at", { withTimezone: true }),
    /** The cover that was sent on its own, or given up. */
    coverAssetId: uuid("cover_asset_id"),
    /** The worker that sends the bytes: which, and until when it has said so. */
    uploadKey: uuid("upload_key"),
    uploadUntil: timestamp("upload_until", { withTimezone: true }),
    uploadTries: smallint("upload_tries").notNull().default(0),
    /** Why it waits for the owner, or why the Studio gave up. */
    problem: text("problem").$type<PostProblem>(),
    /** Since when the owner knows that it could not be stopped or changed there. */
    stuckAt: timestamp("stuck_at", { withTimezone: true }),
    /** What happened to it, in order. */
    story: jsonb("story").$type<PostStoryLine[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.videoId, t.platform] }),
    index("post_planned_at_idx").on(t.plannedAt),
    // Two videos never go out at one hour of a channel (FR-PO-3).
    uniqueIndex("post_hour_once")
      .on(t.channelId, t.platform, t.plannedAt)
      .where(sql`${t.state} in ('planned', 'handed', 'sending')`),
    check(
      "post_link_when_posted",
      sql`${t.link} IS NULL OR ${t.postedAt} IS NOT NULL`,
    ),
  ],
);

const counts = {
  views: bigint("views", { mode: "number" }),
  likes: bigint("likes", { mode: "number" }),
  comments: bigint("comments", { mode: "number" }),
  shares: bigint("shares", { mode: "number" }),
  saves: bigint("saves", { mode: "number" }),
  averageWatchMs: bigint("average_watch_ms", { mode: "number" }),
  after3s: real("after_3s"),
  final: boolean("final").notNull().default(false),
};

/**
 * What a platform tells about a post that is out (FR-ST-1, ADR-M22): as it is
 * now, and when it is asked again. Null: it did not give that number. Read and
 * written only by `posting/numbers.ts`.
 */
export const postNumbers = pgTable(
  "post_numbers",
  {
    videoId: uuid("video_id").notNull(),
    platform: text("platform").$type<PostingPlatform>().notNull(),
    /** What names the post: its id or its link. Another one is another post. */
    source: text("source").notNull(),
    /** The account it is read with: another one cannot. */
    externalId: text("external_id").notNull(),
    /** The platform's id of it; null: to be found by its link. */
    ref: text("ref"),
    /** Whoever asks moves it on first, so nobody else asks meanwhile. Null: never again. */
    nextAt: timestamp("next_at", { withTimezone: true }),
    readAt: timestamp("read_at", { withTimezone: true }),
    ...counts,
    /** Who still watches, at even steps over the film. */
    watching: real("watching").array(),
    /** The numbers that are from before `read_at`, and from when. */
    older: jsonb("older")
      .$type<Partial<Record<keyof PostNumbers, string>>>()
      .notNull()
      .default({}),
    /** Why the last try gave nothing. */
    problem: text("problem").$type<NumbersProblem>(),
  },
  (t) => [
    primaryKey({ columns: [t.videoId, t.platform] }),
    foreignKey({
      name: "post_numbers_post_fk",
      columns: [t.videoId, t.platform],
      foreignColumns: [post.videoId, post.platform],
    }).onDelete("cascade"),
  ],
);

/** The last answer of each day (UTC) on which the platform was asked. */
export const postNumbersDay = pgTable(
  "post_numbers_day",
  {
    videoId: uuid("video_id").notNull(),
    platform: text("platform").$type<PostingPlatform>().notNull(),
    day: date("day", { mode: "string" }).notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    ...counts,
  },
  (t) => [
    primaryKey({ columns: [t.videoId, t.platform, t.day] }),
    foreignKey({
      name: "post_numbers_day_numbers_fk",
      columns: [t.videoId, t.platform],
      foreignColumns: [postNumbers.videoId, postNumbers.platform],
    }).onDelete("cascade"),
  ],
);

/** The followers of an account, day by day (UTC). They outlive a disconnection. */
export const accountFollowers = pgTable(
  "account_followers",
  {
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channel.id, { onDelete: "cascade" }),
    platform: text("platform").$type<PostingPlatform>().notNull(),
    /** The platform's id of the account: another account counts by itself. */
    externalId: text("external_id").notNull(),
    day: date("day", { mode: "string" }).notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
    /** Null: the platform does not tell. */
    followers: bigint("followers", { mode: "number" }),
  },
  (t) => [
    primaryKey({ columns: [t.channelId, t.platform, t.externalId, t.day] }),
  ],
);

export const POST_MESSAGE_KINDS = [
  "yes",
  "stop",
  "late",
  "unsure",
  "failed",
  "stuck",
  "sign_in",
  "ends",
  "online",
] as const;
export type PostMessageKind = (typeof POST_MESSAGE_KINDS)[number];
/** What the Autopilot asked or told the owner (FR-AP-8). `about` begins with an id, as in the others. */
export const AUTOPILOT_MESSAGE_KINDS = [
  "ap_topic",
  "ap_step",
  "ap_note",
  "ap_finished",
  "ap_made",
  "ap_day",
] as const;
export type AutopilotMessageKind = (typeof AUTOPILOT_MESSAGE_KINDS)[number];

/**
 * What the owner was asked or told about a post or an account (FR-NT-3): what
 * they saw, and the message in Telegram, which follows what happens. Without a
 * foreign key, so that the message of what was deleted can still say so.
 */
export const postMessage = pgTable(
  "post_message",
  {
    /** On its buttons too: it tells which message was answered. */
    id: id(),
    kind: text("kind")
      .$type<PostMessageKind | AutopilotMessageKind>()
      .notNull(),
    /** A video, a video and a platform, or an account. */
    about: text("about").notNull(),
    /** The hour it named; an answer counts for this hour only. */
    at: timestamp("at", { withTimezone: true }).notNull(),
    platforms: jsonb("platforms").$type<Platform[]>().notNull(),
    /** The film, cover and text the owner is asked about, by platform, as a hash. */
    seen: jsonb("seen").$type<Partial<Record<Platform, string>>>().notNull(),
    /** Of the video, or the name of the channel for an account. */
    title: text("title").notNull(),
    channelId: uuid("channel_id").notNull(),
    /** Null: not in Telegram. */
    messageId: bigint("message_id", { mode: "number" }),
    /** What the message shows now. */
    shown: jsonb("shown").$type<Card>(),
    /** Telegram was off when it was news: not told later. */
    muted: boolean("muted").notNull(),
    /** Nothing more comes of it, and its buttons are gone. */
    doneAt: timestamp("done_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("post_message_open_once")
      .on(t.kind, t.about, t.at)
      .where(sql`${t.doneAt} is null`),
  ],
);

/** One shared cooldown, including across worker or Studio restarts. */
export const aiProbe = pgTable("ai_probe", {
  id: smallint("id").primaryKey(),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
});

/** Short history for measuring the change across one video (V14-3). */
export const aiUsage = pgTable("ai_usage", {
  at: timestamp("at", { withTimezone: true }).primaryKey(),
  limits: jsonb("limits").$type<AiLimits>().notNull(),
});

/** A worker the Studio has heard from (FR-UI-3): one row per runtime. */
export const worker = pgTable("worker", {
  id: text("id").primaryKey(),
  runtime: text("runtime"),
  commit: text("commit"),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
});

/** A job a worker has now, and what it is doing (FR-PL-10). The row goes when the attempt ends. */
export const jobRun = pgTable(
  "job_run",
  {
    /** pg-boss's id: the same for every attempt of the job. */
    jobId: text("job_id").primaryKey(),
    kind: text("kind").$type<JobKind>().notNull(),
    /** Not unique: the drawings of one storyboard run side by side (V12-62). */
    stepId: uuid("step_id").references(() => step.id, { onDelete: "cascade" }),
    scanId: uuid("scan_id")
      .unique()
      .references(() => trendScan.id, { onDelete: "cascade" }),
    takeId: uuid("take_id")
      .unique()
      .references(() => voiceTake.id, { onDelete: "cascade" }),
    styleRunId: uuid("style_run_id")
      .unique()
      .references(() => styleRun.id, { onDelete: "cascade" }),
    workerId: text("worker_id")
      .notNull()
      .references(() => worker.id, { onDelete: "cascade" }),
    attempt: integer("attempt").notNull(),
    phase: text("phase").$type<JobPhase>(),
    percent: smallint("percent"),
    agent: text("agent").$type<AgentId>(),
    site: text("site"),
    pages: integer("pages"),
    tookOverFrom: text("took_over_from").$type<AgentId>(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    check(
      "job_run_one_subject",
      sql`num_nonnulls(${t.stepId}, ${t.scanId}, ${t.takeId}, ${t.styleRunId}) = 1`,
    ),
  ],
);

/** Internal backup watch state. These rows are excluded from the activity feed. */
export const BACKUP_EVENT_TYPES = [
  "backup_monitoring_started",
  "backup_saved",
  "backup_overdue",
] as const;
type BackupEventType = (typeof BACKUP_EVENT_TYPES)[number];

/**
 * What happened, when and who did it (FR-UI-4). `type` and `actor` are text:
 * a new kind of event needs no migration. `data` is `EventData`, which has no
 * free text (NFR-5).
 */
export const event = pgTable(
  "event",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    type: text("type").$type<EventType | BackupEventType>().notNull(),
    actor: text("actor").$type<Actor>().notNull(),
    agent: text("agent").$type<AgentId>(),
    channelId: uuid("channel_id").references(() => channel.id, {
      onDelete: "set null",
    }),
    videoId: uuid("video_id").references(() => video.id, {
      onDelete: "cascade",
    }),
    stepKind: stepKindEnum("step_kind"),
    stepVersion: integer("step_version"),
    data: jsonb("data").$type<EventData>().notNull().default({}),
    /** Only a notification can be unread (FR-NT-2). */
    readAt: timestamp("read_at", { withTimezone: true }),
    /** Out of the notification centre; the activity log still shows it. */
    clearedAt: timestamp("cleared_at", { withTimezone: true }),
  },
  (t) => [
    index("event_video_idx").on(t.videoId, t.id),
    index("event_channel_idx").on(t.channelId, t.id),
    index("event_type_idx").on(t.type, t.id),
  ],
);

/** V12-92: committed alongside the deletion, survives a crash or a partial bucket failure. */
export const objectDeletion = pgTable("object_deletion", {
  objectKey: text("object_key").primaryKey(),
  finishAfter: timestamp("finish_after", { withTimezone: true }).notNull(),
});

export * from "./autopilot.js";
