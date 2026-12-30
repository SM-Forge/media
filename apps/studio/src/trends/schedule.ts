import { DEFAULT_DISCOVERY, DEFAULT_POSTING } from "@media/schema";
import { and, between, eq, or } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { channelDiscovery, channelPosting, trendScan } from "../db/schema.js";
import type { ScanClock, ScanSlot } from "../domain/index.js";
import type { Tx } from "../pipeline/steps.js";

/**
 * In `channel_discovery.scan_time`, in place of HH:MM: the channel has its own
 * preferences but follows the Studio's daily schedule (V15-02).
 */
export const STUDIO_SCHEDULE = "studio";

export interface ScanRules extends ScanClock {
  /** Whose schedule: the Studio's (`TREND_SCAN_CRON`, UTC days) or the channel's own. */
  follows: "studio" | "channel";
  /** Only of its own schedule. */
  dailyScan: boolean;
  resultLimit: number;
}

type Saved = typeof channelDiscovery.$inferSelect;

export function rulesOf(
  saved: Saved | null | undefined,
  timeZone: string | null | undefined,
): ScanRules {
  const own = saved && saved.scanTime !== STUDIO_SCHEDULE ? saved : undefined;
  return {
    follows: own ? "channel" : "studio",
    dailyScan: own?.dailyScan ?? false,
    time: own?.scanTime ?? "",
    timeZone: timeZone ?? DEFAULT_POSTING.timeZone,
    resultLimit: saved?.resultLimit ?? DEFAULT_DISCOVERY.resultLimit,
  };
}

export async function readRules(tx: Tx, channelId: string): Promise<ScanRules> {
  const [saved] = await tx
    .select()
    .from(channelDiscovery)
    .where(eq(channelDiscovery.channelId, channelId));
  const [posting] = await tx
    .select({ timeZone: channelPosting.timeZone })
    .from(channelPosting)
    .where(eq(channelPosting.channelId, channelId));
  return rulesOf(saved, posting?.timeZone);
}

/**
 * Whether the channel was searched for this day, by hand or not and however it
 * ended. One that began since the slot's time counts too: its date can differ
 * when the owner changed the zone or the schedule.
 */
export async function searchedFor(
  db: Db | Tx,
  channelId: string,
  slot: ScanSlot,
  now: Date,
): Promise<boolean> {
  const found = await db
    .select({ id: trendScan.id })
    .from(trendScan)
    .where(
      and(
        eq(trendScan.channelId, channelId),
        or(
          eq(trendScan.date, slot.day),
          between(trendScan.createdAt, slot.at, now),
        ),
      ),
    )
    .limit(1);
  return found.length > 0;
}
