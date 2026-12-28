import type { StepFailure } from "@media/schema";
import { wallClock } from "./posting.js";

// The rules behind the pause and the daily maximum of the Autopilot (PRD FR-AP-2,
// FR-AP-3, ADR-M25).

/** What a program says when this computer has no internet. */
const NO_INTERNET =
  /\b(ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH|ECONNREFUSED|ECONNRESET|ETIMEDOUT|fetch failed|connection error|network error|unable to connect|error sending request|could not resolve|internet connection|stream disconnected)\b/i;

/**
 * What "failed" means for the pause after failures, and the only place that
 * says so: a step of the video ended as failed, after its own new tries, by a
 * fault of the work itself. Not a failure: an AI limit (that step is paused, not
 * failed), the owner's cancel or No, a job no worker reported on (the Mac slept
 * or was off), and no internet.
 */
export const countsAsFailed = (
  failure: StepFailure,
  /** False: the job expired, and nobody said how it went. */
  reported: boolean,
): boolean =>
  reported &&
  failure.reason !== "usage_limit" &&
  failure.reason !== "cancelled" &&
  !NO_INTERNET.test(failure.detail);

/** The date on the calendar there, as `2026-12-28`. A day has 23 or 25 hours when the clocks change. */
export const dayIn = (timeZone: string, at: Date): string =>
  new Date(wallClock(timeZone, at.getTime())).toISOString().slice(0, 10);

/**
 * The time zone of the owner's day: the one in which most of the channels post;
 * if two are even, the one of the channel that is there longer.
 */
export function ownersZone(
  /** Of the channels with posting hours, the oldest first. */
  zones: readonly string[],
): string {
  const count = (zone: string) => zones.filter((z) => z === zone).length;
  let most = "UTC";
  for (const zone of zones) if (count(zone) > count(most)) most = zone;
  return most;
}
