import type { PostNumbers } from "@media/schema";

// When a post is asked for its numbers, and what becomes of the old ones
// (PRD FR-ST-1, ADR-M22).

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Up to this age, one reading in each of these steps. */
const STEPS = [
  { until: 2 * DAY, each: 3 * HOUR },
  { until: 28 * DAY, each: DAY },
  { until: 91 * DAY, each: 7 * DAY },
  { until: 365 * DAY, each: 30 * DAY },
];

/**
 * When a post is read again; null: never. The hours are counted from the post
 * itself: so they do not drift, and after a sleep there is one reading, not
 * all those that were missed.
 */
export function nextReading(postedAt: number, now: number): number | null {
  const age = Math.max(0, now - postedAt);
  const step = STEPS.find((s) => age < s.until);
  if (!step) return null;
  const next = (Math.floor(age / step.each) + 1) * step.each;
  return next > STEPS.at(-1)!.until ? null : postedAt + next;
}

/** Where one answer tells all posts of an account (ADR-M33): how long each is read. */
export const LISTED_MS = 30 * DAY;

/**
 * When such an account is read again: at the same hour each day, so it does
 * not drift; after a sleep, not twice within half a day.
 */
export const nextOfAll = (due: number, now: number): number =>
  due + (Math.floor((now + DAY / 2 - due) / DAY) + 1) * DAY;

export interface Known {
  numbers: PostNumbers;
  readAt: Date;
  older: Partial<Record<keyof PostNumbers, string>>;
}

/**
 * A number the platform gave before and does not give now stays, with the time
 * it is from. `final` is always of now.
 */
export function withOlder(
  before: Known | null,
  now: PostNumbers,
): Pick<Known, "numbers" | "older"> {
  const older: Known["older"] = {};
  if (!before) return { numbers: now, older };
  const kept = Object.entries(before.numbers).filter(
    ([field, value]) =>
      value !== null && now[field as keyof PostNumbers] === null,
  );
  for (const [field] of kept) {
    const name = field as keyof PostNumbers;
    older[name] = before.older[name] ?? before.readAt.toISOString();
  }
  return { numbers: { ...now, ...Object.fromEntries(kept) }, older };
}
