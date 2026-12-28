import { REPAIRS_PER_VIDEO, type StepFailure } from "@media/schema";
import { wallClock } from "./posting.js";

// The rules behind the pause and the daily maximum of the Autopilot (PRD FR-AP-2,
// FR-AP-3, ADR-M25).

/** What a program says when this computer has no internet. */
const NO_INTERNET =
  /\b(ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH|ECONNREFUSED|ECONNRESET|ETIMEDOUT|fetch failed|connection error|network error|unable to connect|error sending request|could not resolve|internet connection|stream disconnected)\b/i;

/** A film with a fault, or a broken one, at the end of its check. */
export interface FaultyFilm {
  /** The repairs this video had before. */
  repairs: number;
}

/**
 * What "failed" means for the pause after failures, and the only place that
 * says so: a step of the video ended as failed, after its own new tries, by a
 * fault of the work itself. Not a failure: an AI limit (that step is paused, not
 * failed), the owner's cancel or No, a job no worker reported on (the Mac slept
 * or was off), and no internet. Nor what waits for the owner for another reason,
 * such as sources that contradict each other.
 *
 * A film counts when it still has a fault after its one repair, or a new one.
 */
export const countsAsFailed = (
  failure: StepFailure | FaultyFilm,
  /** False: the job expired, and nobody said how it went. */
  reported: boolean,
): boolean =>
  "repairs" in failure
    ? failure.repairs >= REPAIRS_PER_VIDEO
    : reported &&
      failure.reason !== "usage_limit" &&
      failure.reason !== "cancelled" &&
      !NO_INTERNET.test(failure.detail);

/** The date on the calendar there, as `2026-12-28`. A day has 23 or 25 hours when the clocks change. */
export const dayIn = (timeZone: string, at: Date): string =>
  new Date(wallClock(timeZone, at.getTime())).toISOString().slice(0, 10);
