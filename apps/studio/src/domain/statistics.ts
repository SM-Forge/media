import {
  FIRST_COMPARISON,
  middle,
  type ChannelNumbers,
  type Compared,
  type PostingHour,
} from "@media/schema";
import { instantOf, wallClock } from "./posting.js";

// What the statistics pages say about views (PRD FR-ST-2, ADR-M22). Videos are
// compared at the same age, and views per day come from between two readings.
// Everything here is about one platform, but for the posting hours.

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** The ages, in days, at which videos are compared. */
export const AGES = [2, 3, 7, 14, 28] as const;
/** A reading further than this from an age says nothing about it. */
export const NEAR_MS = 1.5 * DAY;

export interface Reading {
  at: number;
  views: number;
}
export interface Measured {
  postedAt: number;
  /** Oldest first. */
  readings: readonly Reading[];
}

const between = (a: Reading, b: Reading, at: number) =>
  a.views + ((b.views - a.views) * (at - a.at)) / (b.at - a.at);

/** The views at an age, between the readings around it; undefined: not known. */
export function viewsAt(
  { postedAt, readings }: Measured,
  days: number,
): number | undefined {
  const at = postedAt + days * DAY;
  const after = readings.find((r) => r.at >= at);
  const before = readings.findLast((r) => r.at < at) ?? {
    at: postedAt,
    views: 0,
  };
  if (!after || after.at - at > NEAR_MS || at - before.at > NEAR_MS)
    return undefined;
  return Math.round(between(before, after, at));
}

/** Each post beside the others, at the greatest age that enough of them share with it. */
export function compare(posts: readonly Measured[]): {
  compared: (Compared | null)[];
  /** The posts with views from their first days. */
  measured: number;
} {
  const ages = AGES.map((days) => {
    const views = posts.map((p) => viewsAt(p, days));
    const known = views.filter((v) => v !== undefined);
    return { days, views, known, usual: Math.round(middle(known) ?? 0) };
  });
  const usable = ages
    .filter((a) => a.known.length >= FIRST_COMPARISON && a.usual > 0)
    .reverse();
  return {
    compared: posts.map((_, i) => {
      const age = usable.find((a) => a.views[i] !== undefined);
      if (!age) return null;
      const views = age.views[i]!;
      return {
        days: age.days,
        views,
        usual: age.usual,
        times: views / age.usual,
        of: age.known.length,
        above: age.known.filter((v) => v > views).length,
      };
    }),
    measured: posts.filter((_, i) => ages.some((a) => a.views[i] !== undefined))
      .length,
  };
}

/** The last whole days there: their dates, and the instants between them. */
export function lastDays(timeZone: string, now: number, count: number) {
  const today = Math.floor(wallClock(timeZone, now) / DAY) * DAY;
  const starts = Array.from(
    { length: count + 1 },
    (_, i) => today - (count - i) * DAY,
  );
  return {
    days: starts
      .slice(0, -1)
      .map((d) => new Date(d).toISOString().slice(0, 10)),
    edges: starts.map((d) => instantOf(timeZone, d)),
  };
}

/**
 * A platform can take views back. Then the ones before were too many: no
 * reading counts more than a later one, so no day is below zero and all days
 * together are what the post has now.
 */
function settled(readings: readonly Reading[]): Reading[] {
  let least = Infinity;
  return readings
    .toReversed()
    .map(({ at, views }) => ({ at, views: (least = Math.min(least, views)) }))
    .reverse();
}

/**
 * Until when the views are known. A post in its first four weeks is read every
 * day: until all of those are read, a day is not whole. One that is not read
 * any more holds nothing up.
 */
function knownUntil(posts: readonly Measured[]): number {
  const last = posts.map((p) => ({
    postedAt: p.postedAt,
    at: p.readings.at(-1)!.at,
  }));
  const newest = Math.max(...last.map((l) => l.at));
  return Math.min(
    newest,
    ...last
      .filter((l) => l.at - l.postedAt < 28 * DAY && newest - l.at < 2 * DAY)
      .map((l) => l.at),
  );
}

/** New views in each span between two `edges`: the difference of two readings, evenly over the time between them. */
export function viewsPerDay(
  all: readonly Measured[],
  edges: readonly number[],
): (number | null)[] {
  const posts = all.filter((p) => p.readings.length > 0);
  const until = knownUntil(posts);
  const first = Math.min(...posts.map((p) => p.postedAt));
  const steps = posts.flatMap(({ postedAt, readings }) => {
    const points = [{ at: postedAt, views: 0 }, ...settled(readings)];
    return points.slice(1).map((to, i) => ({ from: points[i]!, to }));
  });
  return edges.slice(1).map((end, i) => {
    const start = edges[i]!;
    if (end > until || end <= first) return null;
    let views = 0;
    for (const { from, to } of steps) {
      const a = Math.max(start, from.at);
      const b = Math.min(end, to.at);
      if (b > a) views += between(from, to, b) - between(from, to, a);
    }
    return Math.round(views);
  });
}

/** An hour with fewer videos than this says nothing. */
export const HOUR_VIDEOS = 5;
/** Went out this long after an hour, or a little before: it was for that hour. */
const LATE = 60;
const EARLY = 10;
const WEEK = 7 * 24 * 60;

/** How the videos did that went out at each posting hour. */
export function hoursOf(
  { hours, timeZone }: { hours: readonly PostingHour[]; timeZone: string },
  videos: readonly { postedAt: number; times: number }[],
): ChannelNumbers["hours"] {
  const slots = [
    ...new Set(hours.flatMap((h) => h.days.map((day) => `${day} ${h.time}`))),
  ].map((slot) => {
    const [day, time] = slot.split(" ") as [string, string];
    const [h, m] = time.split(":").map(Number) as [number, number];
    return {
      day: Number(day),
      time,
      minute: ((Number(day) - 1) * 24 + h) * 60 + m,
      times: [] as number[],
    };
  });
  for (const v of videos) {
    // 1970-01-01 was a Thursday; the week begins on Monday.
    const minute = wallClock(timeZone, v.postedAt) / MINUTE + 3 * 24 * 60;
    const late = (s: { minute: number }) =>
      ((((minute - s.minute + EARLY) % WEEK) + WEEK) % WEEK) - EARLY;
    const [slot] = slots
      .filter((s) => late(s) < LATE)
      .sort((a, b) => Math.abs(late(a)) - Math.abs(late(b)));
    slot?.times.push(v.times);
  }
  return slots
    .map(({ day, time, times }) => {
      const its = times.length < HOUR_VIDEOS ? null : middle(times)!;
      const most = (which: (k: number) => boolean) =>
        times.filter(which).length * 3 >= times.length * 2;
      return {
        day,
        time,
        videos: times.length,
        times: its,
        stands:
          its === null
            ? null
            : its >= 1.25 && most((k) => k > 1)
              ? ("better" as const)
              : its <= 0.8 && most((k) => k < 1)
                ? ("worse" as const)
                : null,
      };
    })
    .sort((a, b) => (b.times ?? -1) - (a.times ?? -1));
}
