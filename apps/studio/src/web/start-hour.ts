import { addDays, dateOf, dayOf, timeOf } from "./calendar-week.js";

// The hour a video starts at (PRD FR-PL-12), as the owner says it: a time such
// as `23:00`, on the clock of this browser. The Studio only gets the instant.

const HOUR_MS = 60 * 60 * 1000;
const USUAL_HOUR = "23:00";
const KEY = "start-hour";
const HOUR = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The hour the owner used last, in this browser. */
export function lastHour(): string {
  try {
    const kept = localStorage.getItem(KEY);
    return kept && HOUR.test(kept) ? kept : USUAL_HOUR;
  } catch {
    // Blocked storage: the usual one each time.
    return USUAL_HOUR;
  }
}

export function keepHour(time: string): void {
  try {
    localStorage.setItem(KEY, time);
  } catch {
    // Blocked storage: it is asked again.
  }
}

/**
 * The next time a clock here shows `time`: today, or tomorrow when it has
 * passed. Undefined when it is no time. In the night the clocks change, a time
 * that is skipped is the hour after it, and one that comes twice is the first
 * of the two still to come.
 */
export function nextAt(time: string, now: Date): Date | undefined {
  if (!HOUR.test(time)) return undefined;
  const today = new Date(`${dayOf(now)}T${time}`);
  if (today > now) return today;
  const again = new Date(today.getTime() + HOUR_MS);
  if (again > now && timeOf(again) === time) return again;
  return new Date(`${dayOf(addDays(dateOf(dayOf(now))!, 1))}T${time}`);
}

const words = (d: Date, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", options).format(d);
const isTomorrow = (at: Date, now: Date) =>
  dayOf(at) === dayOf(addDays(dateOf(dayOf(now))!, 1));

/** For a sentence: `today at 23:00`, `tomorrow (Monday) at 00:30`. */
export function startsWhen(at: Date, now: Date): string {
  if (at <= now) return "in a moment";
  const day =
    dayOf(at) === dayOf(now)
      ? "today"
      : isTomorrow(at, now)
        ? `tomorrow (${words(at, { weekday: "long" })})`
        : `on ${words(at, { weekday: "long", day: "numeric", month: "long" })}`;
  return `${day} at ${timeOf(at)}`;
}

/** For a list: `Starts today, 23:00`. */
export function startsShort(at: Date, now: Date): string {
  if (at <= now) return "Starts in a moment";
  const day =
    dayOf(at) === dayOf(now)
      ? "today"
      : isTomorrow(at, now)
        ? "tomorrow"
        : words(at, { day: "numeric", month: "short" });
  return `Starts ${day}, ${timeOf(at)}`;
}
