import { z } from "zod";
import { Id } from "./common.js";
import { MAX_TREND_TOPICS } from "./trends.js";

// How a channel searches for topics and how long it keeps them (V15-01). The
// Studio stores these; the daily scan follows them in a later task.

const Days = z.number().int().min(1).max(365);

export const DiscoveryPreferences = z
  .strictObject({
    /** Search once a day. */
    dailyScan: z.boolean(),
    /** When, on the clock of the channel's posting zone. */
    scanTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM"),
    /** Most topics one search keeps. */
    resultLimit: z.number().int().min(1).max(MAX_TREND_TOPICS),
    /** How long a topic may still be chosen for a video. */
    eligibleDays: Days,
    /** How long an unused or dismissed topic is kept. Used ones are kept forever. */
    retentionDays: Days,
    /** Wait for the day's search before a topic is chosen. */
    waitForSearch: z.boolean(),
    /** Without a fresh topic, an older one that is still eligible will do. */
    olderFallback: z.boolean(),
    /** A topic the owner confirmed is not exchanged. */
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

/** `GET` and `PUT /api/channels/:id/discovery` (the `PUT` takes `DiscoveryPreferences`). */
export const ChannelDiscovery = z.strictObject({
  channelId: Id,
  /** False until saved: then the daily search follows `legacyCron`, not `preferences`. */
  configured: z.boolean(),
  /** The channel's posting zone; `scanTime` is on its clock. */
  timeZone: z.string(),
  /** The Studio's own daily schedule (cron, UTC); null when it is off. */
  legacyCron: z.string().nullable(),
  preferences: DiscoveryPreferences,
});
export type ChannelDiscovery = z.infer<typeof ChannelDiscovery>;
