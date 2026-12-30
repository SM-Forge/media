import {
  DEFAULT_DISCOVERY,
  type DiscoveryPreferences,
  type TrendScanStatus,
} from "@media/schema";
import { dailyCronTime, slotAt, type ScanClock } from "../domain/index.js";
import { rulesOf } from "../trends/schedule.js";

// What the planner knows of a channel's searches (V15-10): when the day's one
// is, and whether the making of a video waits for it.

export interface Scan {
  /** The day it is for. */
  date: string;
  status: TrendScanStatus;
  /** When it was asked for, in ms. */
  at: number;
}

export interface Searches extends Pick<
  DiscoveryPreferences,
  "waitForSearch" | "olderFallback" | "lockConfirmed" | "eligibleDays"
> {
  /** Null: there is no daily search, or its time is not known. */
  clock: ScanClock | null;
  /** Of the last days, the newest first. */
  scans: readonly Scan[];
}

const ENDED: readonly TrendScanStatus[] = ["done", "failed"];

export function searchesOf(
  saved: Parameters<typeof rulesOf>[0],
  timeZone: string | null | undefined,
  { cron, sources }: { cron: string | null; sources: boolean },
  scans: readonly Scan[],
): Searches {
  const rules = rulesOf(saved, timeZone);
  const own = rules.follows === "channel";
  const time = own
    ? rules.dailyScan
      ? rules.time
      : undefined
    : dailyCronTime(cron);
  const { waitForSearch, olderFallback, lockConfirmed, eligibleDays } =
    saved ?? DEFAULT_DISCOVERY;
  return {
    ...{ waitForSearch, olderFallback, lockConfirmed, eligibleDays },
    clock:
      time && sources ? { time, timeZone: own ? rules.timeZone : "UTC" } : null,
    scans,
  };
}

/**
 * The search on the day of a moment. `over`: it ended, well or not, so nothing
 * waits for it; a failed one only leaves the topics as they are.
 */
export function searchOn({ clock, scans }: Searches, at: number, now: number) {
  const slot = clock && slotAt(clock, at);
  const running = scans.some((s) => !ENDED.includes(s.status));
  const over =
    !!slot &&
    !running &&
    scans.some(
      (s) => s.date === slot.day || (s.at >= +slot.at && +slot.at <= now),
    );
  return { at: slot ? +slot.at : null, over, running };
}

/**
 * When the choice of a topic may be made for a video that would begin at
 * `makeAt`: then, or after that day's search. Never later than `last`: a search
 * that is late, or never comes, costs no hour.
 */
export function afterSearch(
  s: Searches,
  { makeAt, last, now }: { makeAt: number; last: number; now: number },
): number {
  if (!s.waitForSearch) return makeAt;
  const begin = Math.max(makeAt, now);
  if (begin >= last) return makeAt;
  const { at, over, running } = searchOn(s, begin, now);
  // It runs now: how long it takes is not known, the next look says.
  if (running && begin - now < 60_000) return now + 60_000;
  if (at === null || over || at >= last) return makeAt;
  // Its time has come and it has not begun yet: the same.
  return at > begin ? at : begin > now ? makeAt : now + 60_000;
}
