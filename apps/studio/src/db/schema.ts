// Data model (TRD §5). Enum values come from @media/schema, so the API types
// and the database cannot drift apart. Change a table here, then run
// `npm run db:generate -w @media/studio` and commit the new migration.
import {
  AssetKind,
  Language,
  LibraryItemKind,
  LibraryScope,
  Mode,
  StepKind,
  StepStatus,
  TtlClass,
  VideoStatus,
  type AgentId,
  type BrandKit,
  type Mode as ModeT,
  type Platform,
  type StepFailure,
  type StepKind as StepKindT,
  type TopicInput,
  type TopicSource,
  type VoiceConfig,
} from "@media/schema";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

/** Zod 4 types `.options` as a plain array; pgEnum needs a non-empty tuple. */
const values = <T extends string>(e: { options: readonly T[] }) =>
  e.options as [T, ...T[]];

export const languageEnum = pgEnum("language", values(Language));
export const stepKindEnum = pgEnum("step_kind", values(StepKind));
export const stepStatusEnum = pgEnum("step_status", values(StepStatus));
export const modeEnum = pgEnum("mode", values(Mode));
export const videoStatusEnum = pgEnum("video_status", values(VideoStatus));
export const libraryScopeEnum = pgEnum("library_scope", values(LibraryScope));
export const libraryItemKindEnum = pgEnum(
  "library_item_kind",
  values(LibraryItemKind),
);
export const assetKindEnum = pgEnum("asset_kind", values(AssetKind));
export const ttlClassEnum = pgEnum("ttl_class", values(TtlClass));

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** One row (id = 1): global settings (PRD FR-PL-5, TRD §9). */
export const settings = pgTable(
  "settings",
  {
    id: smallint("id").primaryKey().default(1),
    globalAuto: boolean("global_auto").notNull().default(false),
    ttl: jsonb("ttl")
      .$type<{ "14d": number; "60d": number }>()
      .notNull()
      .default({ "14d": 14, "60d": 60 }),
    telegramChatRef: text("telegram_chat_ref"),
    updatedAt: updatedAt(),
  },
  (t) => [check("settings_single_row", sql`${t.id} = 1`)],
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
  avatar: jsonb("avatar").$type<null>(),
  agentOrder: text("agent_order").array().$type<AgentId[]>().notNull(),
  defaultModes: jsonb("default_modes")
    .$type<Partial<Record<StepKindT, ModeT>>>()
    .notNull()
    .default({}),
  topicSources: jsonb("topic_sources")
    .$type<TopicSource[]>()
    .notNull()
    .default([]),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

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
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("video_channel_id_idx").on(t.channelId, t.createdAt)],
);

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
    modeOverride: modeEnum("mode_override"),
    input: jsonb("input").notNull().default({}),
    output: jsonb("output"),
    comment: text("comment"),
    rationale: text("rationale"),
    stale: boolean("stale").notNull().default(false),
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
