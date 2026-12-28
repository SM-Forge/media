import {
  QUIET_HOURS,
  type PostingSettings,
  type YesReason,
} from "@media/schema";
import { instantOf, wallClock } from "./posting.js";

// Whether a finished video of the Autopilot may go out (PRD FR-AP-5, ADR-M27).
// One rule for the part that posts, the pages and the messages.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** So much later than set the message may arrive: Telegram can be away for a moment. */
export const TELL_GRACE_MS = 30 * MINUTE;

const minutes = (time: string): number => {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return (h * 60 + m) * MINUTE;
};
const FROM = minutes(QUIET_HOURS.from);
const TO = minutes(QUIET_HOURS.to);

/** Between 22:00 and 07:00 there. */
export function isQuiet(timeZone: string, now: number): boolean {
  const time = wallClock(timeZone, now) % DAY;
  return time >= FROM || time < TO;
}

/**
 * When the owner is told that a video goes out: `noticeHours` before, and half an
 * hour later at the most (`until`). Where that falls in the quiet hours, it is told
 * the evening before, in the last half hour before they begin: never at night, and
 * never with less time than was set. What is not finished by `until` cannot be told,
 * and waits for a yes.
 */
export function tellingOf(
  hour: number,
  { noticeHours, timeZone }: Pick<PostingSettings, "noticeHours" | "timeZone">,
  quiet: boolean,
): { at: number; until: number } {
  const at = hour - noticeHours * HOUR;
  const until = at + TELL_GRACE_MS;
  if (!quiet) return { at, until };
  const wall = wallClock(timeZone, at);
  const time = wall % DAY;
  const evening = instantOf(
    timeZone,
    wall - time + FROM - (time < TO ? DAY : 0),
  );
  if (isQuiet(timeZone, at))
    return { at: evening - TELL_GRACE_MS, until: evening };
  return { at, until: Math.min(until, evening) };
}

export type Standing =
  | { is: "approved" | "told" | "free" }
  /** To be told between these two. */
  | { is: "will_tell"; at: number; until: number }
  | { is: "waits"; why: YesReason };

export interface StandingFacts {
  on: boolean;
  before: PostingSettings["before"];
  quiet: boolean;
  posting: Pick<PostingSettings, "noticeHours" | "timeZone">;
  /** It is one of the first videos of its channel. */
  first: boolean;
  /** Why it already waits: a promise to the owner. */
  waits: YesReason | null;
  /** The yes, and the message with the Stop: about what would go out now, or about something else. Null: not about this platform. */
  yes: "fits" | "other" | null;
  told: "fits" | "other" | null;
  hour: number;
}

/** What asks the owner more comes first: a setting changed since counts at once. */
export function standingOf(f: StandingFacts, now: number): Standing {
  const waits = (why: YesReason): Standing => ({ is: "waits", why });
  if (f.yes === "fits") return { is: "approved" };
  if (f.yes) return waits("changed");
  if (f.waits) return waits(f.waits);
  if (!f.on) return waits("off");
  if (f.before === "yes") return waits("mode");
  if (f.first) return waits("first");
  if (f.before === "nothing") return { is: "free" };
  if (f.told === "fits") return { is: "told" };
  const { at, until } = tellingOf(f.hour, f.posting, f.quiet);
  if (now < until) return { is: "will_tell", at, until };
  return waits(f.told ? "changed" : "not_told");
}
