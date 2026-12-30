import { z } from "zod";
import { Id } from "./common.js";
import { MAX_TREND_TOPICS, TrendScanSummary } from "./trends.js";

// How a channel searches for topics and how long it keeps them (V15-01). The
// searches follow the first four (V15-02), selection and the lists the two
// windows of days (V15-05), the Autopilot's selections the last three (V15-10).

const Days = z.number().int().min(1).max(365);

export const DiscoveryPreferences = z
  .strictObject({
    /**
     * Follow the Studio's daily schedule: `dailyScan` and `scanTime` then only
     * show it, and the channel's own stored ones are not changed. Absent or
     * false: the channel's own.
     */
    studioSchedule: z.boolean().optional(),
    /** Search once a day. */
    dailyScan: z.boolean(),
    /** When, on the clock of the channel's posting zone. */
    scanTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM"),
    /** Most topics one search keeps. */
    resultLimit: z.number().int().min(1).max(MAX_TREND_TOPICS),
    /** How long after it was found the Autopilot may choose a topic by itself. */
    eligibleDays: Days,
    /**
     * How long an unused or dismissed topic is shown; after it, it is archived,
     * not deleted. Used ones are shown forever.
     */
    retentionDays: Days,
    /**
     * Wait for the day's search before a topic is chosen, but never so long that
     * the hour is lost. Its topics then come before older ones.
     */
    waitForSearch: z.boolean(),
    /** Also topics from before the latest search that was done, while they are eligible. */
    olderFallback: z.boolean(),
    /**
     * A topic the owner confirmed that cannot be made any more is not exchanged:
     * they are asked. False: the next best takes its place.
     */
    lockConfirmed: z.boolean(),
  })
  .refine((p) => p.eligibleDays <= p.retentionDays, {
    message: "a topic cannot be eligible for longer than it is kept",
    path: ["eligibleDays"],
  });
export type DiscoveryPreferences = z.infer<typeof DiscoveryPreferences>;

/** What a channel has until the owner saves its own; the daily search follows the Studio's schedule. */
export const DEFAULT_DISCOVERY = {
  resultLimit: 10,
  eligibleDays: 7,
  retentionDays: 30,
  waitForSearch: false,
  olderFallback: true,
  lockConfirmed: true,
} as const satisfies Partial<DiscoveryPreferences>;

/**
 * The channel's next daily search. `due`: its time has come and it begins
 * within a minute, or when a search that still runs has ended. `stopped`: a
 * Stop holds it. `custom`: the Studio's cron is not a plain daily one, so the
 * hour is not known here.
 */
export const NextScan = z.strictObject({
  state: z.enum(["scheduled", "due", "off", "stopped", "no_sources", "custom"]),
  /** Only with `scheduled` and `due`. */
  at: z.iso.datetime().nullable(),
});
export type NextScan = z.infer<typeof NextScan>;

/** The channel's latest search, by hand or not. */
export const LastScan = TrendScanSummary.extend({
  /** When it was done or failed; from `createdAt`, so its waiting counts. Null while it is unfinished. */
  endedAt: z.iso.datetime().nullable(),
  /** Topics it kept. */
  topics: z.number().int().min(0),
});
export type LastScan = z.infer<typeof LastScan>;

/** `GET` and `PUT /api/channels/:id/discovery` (the `PUT` takes `DiscoveryPreferences`). */
export const ChannelDiscovery = z.strictObject({
  channelId: Id,
  /** False until saved. Whether the daily search follows `legacyCron` says `preferences.studioSchedule`. */
  configured: z.boolean(),
  /** The channel's posting zone; `scanTime` is on its clock. */
  timeZone: z.string(),
  /** The Studio's own daily schedule (cron, UTC); null when it is off. */
  legacyCron: z.string().nullable(),
  preferences: DiscoveryPreferences,
  /**
   * The channel's own stored ones while it follows the Studio's schedule, for
   * when it goes back. Only told; the `PUT` does not take it.
   */
  own: z
    .strictObject({
      dailyScan: DiscoveryPreferences.shape.dailyScan,
      scanTime: DiscoveryPreferences.shape.scanTime,
    })
    .optional(),
  nextScan: NextScan,
  lastScan: LastScan.nullable(),
});
export type ChannelDiscovery = z.infer<typeof ChannelDiscovery>;
