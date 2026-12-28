// The tables of the Autopilot (#396, ADR-M24); `schema.ts` exports them too.
import {
  AUTOPILOT_OFF,
  DEFAULT_AUTOPILOT_FOR_ALL,
  type AutopilotChanges,
  type AutopilotMode,
  type DecisionKind,
  type Platform,
  type YesReason,
  type StoredMark,
} from "@media/schema";
import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import type { Notice } from "../autopilot/notices.js";
import { channel, trendTopic, video } from "./schema.js";

/** For all channels together. One row; whoever counts against the daily maximum locks it. */
export const autopilot = pgTable(
  "autopilot",
  {
    id: smallint("id").primaryKey().default(1),
    dailyMax: smallint("daily_max")
      .notNull()
      .default(DEFAULT_AUTOPILOT_FOR_ALL.dailyMax),
    weekShare: smallint("week_share")
      .notNull()
      .default(DEFAULT_AUTOPILOT_FOR_ALL.weekShare),
  },
  (t) => [
    check("autopilot_single_row", sql`${t.id} = 1`),
    check("autopilot_daily_max", sql`${t.dailyMax} between 1 and 3`),
    check("autopilot_week_share", sql`${t.weekShare} between 30 and 90`),
  ],
);

/** The Autopilot of a channel; no row: `AUTOPILOT_OFF`. */
export const autopilotChannel = pgTable(
  "autopilot_channel",
  {
    channelId: uuid("channel_id")
      .primaryKey()
      .references(() => channel.id, { onDelete: "cascade" }),
    on: boolean("switched_on").notNull().default(AUTOPILOT_OFF.on),
    mode: text("mode")
      .$type<AutopilotMode>()
      .notNull()
      .default(AUTOPILOT_OFF.mode),
    /** Only what differs from the mode and the defaults; read with `readAutopilotChanges`. */
    changes: jsonb("changes").$type<AutopilotChanges>().notNull().default({}),
    /** Every hour before this has its decision (`settleHours`). */
    plannedThrough: timestamp("planned_through", { withTimezone: true }),
    /** What the last look saw in the way of an hour to come. */
    pending: jsonb("pending")
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    /** Hours the owner is still to be told about; taken off once they are. */
    notices: jsonb("notices").$type<Notice[]>().notNull().default([]),
    /** Failed videos in a row (`countsAsFailed`). */
    failures: smallint("failures").notNull().default(0),
    /** It paused itself; only the owner takes that back. */
    pausedAt: timestamp("paused_at", { withTimezone: true }),
  },
  (t) => [
    check("autopilot_channel_mode", sql`${t.mode} in ('ask', 'show', 'full')`),
  ],
);

/**
 * Each video the Autopilot began; only `startByItself` adds one. The rows are
 * counted against the daily maximum, so they outlive their video and channel.
 */
export const autopilotStart = pgTable(
  "autopilot_start",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    channelId: uuid("channel_id").references(() => channel.id, {
      onDelete: "set null",
    }),
    videoId: uuid("video_id")
      .unique()
      .references(() => video.id, { onDelete: "set null" }),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    sensitive: boolean("sensitive").notNull().default(false),
    /** What became of it; null: it is being made, or the owner said no. */
    ended: text("ended").$type<"failed" | "done">(),
    /** How often a check had it repaired: `REPAIRS_PER_VIDEO` at most, which the database holds to. */
    repairs: smallint("repairs").notNull().default(0),
    /** What its check waits for; null: nothing (`autopilot/checks.ts`). */
    checkState: text("check_state").$type<"repair" | "asked" | "left_out">(),
    checkStep: text("check_step").$type<"research" | "final">(),
    /** The posting hour it is made for. Kept from other videos until it is finished (`freeHours`). */
    hour: timestamp("hour", { withTimezone: true }),
    /** Why it waits for a yes. Once the owner was told so, no setting takes that back. */
    waits: text("waits").$type<YesReason>(),
    /** The same for single platforms: the owner was asked about them, or stopped them. */
    held: jsonb("held")
      .$type<Partial<Record<Platform, YesReason>>>()
      .notNull()
      .default({}),
    /** How often the owner said no, stopped it or changed it: an answer to what they saw before that is none. */
    refused: jsonb("refused")
      .$type<Partial<Record<Platform, number>>>()
      .notNull()
      .default({}),
    /** What the owner said yes to, and what the message with the Stop was about: by platform, as a hash of `seenOf`. */
    yes: jsonb("yes").$type<Partial<Record<Platform, string>>>(),
    yesAt: timestamp("yes_at", { withTimezone: true }),
    told: jsonb("told").$type<Partial<Record<Platform, string>>>(),
    toldAt: timestamp("told_at", { withTimezone: true }),
    /** The owner said no: it does not go out unless they say yes after all. */
    noAt: timestamp("no_at", { withTimezone: true }),
  },
  (t) => [
    index("autopilot_start_at_idx").on(t.startedAt),
    index("autopilot_start_channel_idx").on(t.channelId),
    check("autopilot_start_ended", sql`${t.ended} in ('failed', 'done')`),
    check("autopilot_start_repaired_once", sql`${t.repairs} between 0 and 1`),
    check(
      "autopilot_start_yes",
      sql`(${t.yes} is null) = (${t.yesAt} is null) and (${t.told} is null) = (${t.toldAt} is null) and (${t.yesAt} is null or ${t.noAt} is null)`,
    ),
    check(
      "autopilot_start_check",
      sql`(${t.checkState} is null) = (${t.checkStep} is null) and ${t.checkState} in ('repair', 'asked', 'left_out') and ${t.checkStep} in ('research', 'final')`,
    ),
  ],
);

/**
 * What the Autopilot did or left out, and why. Rows are only added; they go
 * with their channel. A deleted video or topic leaves its line, with its title.
 */
export const autopilotDecision = pgTable(
  "autopilot_decision",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    /** Null: about all channels. */
    channelId: uuid("channel_id").references(() => channel.id, {
      onDelete: "cascade",
    }),
    videoId: uuid("video_id").references(() => video.id, {
      onDelete: "set null",
    }),
    topicId: uuid("topic_id").references(() => trendTopic.id, {
      onDelete: "set null",
    }),
    /** The posting hour it is about. */
    hour: timestamp("hour", { withTimezone: true }),
    /** Text: a new kind needs no migration. */
    kind: text("kind").$type<DecisionKind>().notNull(),
    details: jsonb("details").notNull().default({}),
  },
  (t) => [
    index("autopilot_decision_channel_idx").on(t.channelId, t.id),
    index("autopilot_decision_video_idx").on(t.videoId, t.id),
    index("autopilot_decision_topic_idx").on(t.topicId),
    index("autopilot_decision_hour_idx").on(t.channelId, t.hour),
  ],
);

/**
 * What a search said of a text that is no found topic of its own (#399): an own
 * idea, or a video made by hand. By its words, so a changed text is a new one.
 */
export const autopilotMark = pgTable(
  "autopilot_mark",
  {
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channel.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    /** Read with `readMark`. */
    mark: jsonb("mark").$type<StoredMark>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.text] })],
);
