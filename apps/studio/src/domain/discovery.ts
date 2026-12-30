import { instantOf, wallClock } from "./posting.js";

// When a channel's daily search is due (V15-02, FR-TP-2). Each local day has
// one, at its clock time; `instantOf` says what that means when the clocks change.

const DAY = 24 * 60 * 60_000;
/** A search late in the evening may still begin this long after its time, past midnight. */
const GRACE = 60 * 60_000;

export interface ScanClock {
  timeZone: string;
  /** HH:MM */
  time: string;
}

/** The search of one local day. */
export interface ScanSlot {
  /** YYYY-MM-DD, on the calendar there. */
  day: string;
  at: Date;
}

function slotOn({ timeZone, time }: ScanClock, day: number): ScanSlot {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return {
    day: new Date(day).toISOString().slice(0, 10),
    at: new Date(instantOf(timeZone, day + (h * 60 + m) * 60_000)),
  };
}

/** The search of the local day `at` is in, past or to come. */
export const slotAt = (clock: ScanClock, at: number): ScanSlot =>
  slotOn(clock, dayThere(clock, new Date(at)));

const dayThere = (clock: ScanClock, now: Date) =>
  Math.floor(wallClock(clock.timeZone, now.getTime()) / DAY) * DAY;

/**
 * The search whose time has come, whether it began or not: today's until
 * midnight, so a Studio that was off catches up on it, but never on older days.
 */
export function dueSlot(clock: ScanClock, now: Date): ScanSlot | undefined {
  const day = dayThere(clock, now);
  const today = slotOn(clock, day);
  if (today.at <= now) return today;
  const yesterday = slotOn(clock, day - DAY);
  return now.getTime() - yesterday.at.getTime() <= GRACE
    ? yesterday
    : undefined;
}

/** The first search still to come, on a day that has none yet. */
export function nextSlot(
  clock: ScanClock,
  now: Date,
  searched: ReadonlySet<string>,
): ScanSlot {
  let day = dayThere(clock, now);
  let slot = slotOn(clock, day);
  while (slot.at <= now || searched.has(slot.day))
    slot = slotOn(clock, (day += DAY));
  return slot;
}

/** The time of a plain daily cron (`30 5 * * *`) as HH:MM; undefined for any other. */
export function dailyCronTime(cron: string | null): string | undefined {
  const daily = /^(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+\*$/.exec(cron ?? "");
  return daily
    ? `${daily[2]!.padStart(2, "0")}:${daily[1]!.padStart(2, "0")}`
    : undefined;
}
