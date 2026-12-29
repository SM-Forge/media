import {
  obstacles,
  PostingPlatform,
  type AccountState,
  type Obstacle,
  type Platform,
  type PostingHour,
  type PostText,
} from "@media/schema";

// When a channel posts and what of a video goes out (PRD FR-PO-3, FR-PO-11).

const DAY = 24 * 60 * 60_000;
const clocks = new Map<string, Intl.DateTimeFormat>();

/** What the clocks show there, written as if it were UTC. */
export function wallClock(timeZone: string, ms: number): number {
  let clock = clocks.get(timeZone);
  if (!clock) {
    clock = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    clocks.set(timeZone, clock);
  }
  const p = Object.fromEntries(
    clock.formatToParts(ms).map(({ type, value }) => [type, Number(value)]),
  );
  return Date.UTC(p.year!, p.month! - 1, p.day, p.hour, p.minute, p.second);
}

/**
 * When the clocks there show this. An hour that comes twice, as the clocks go
 * back, is its first one; an hour that is skipped is as far after the change
 * as it would have been: 02:30 becomes 03:30.
 */
export function instantOf(timeZone: string, wall: number): number {
  const offset = (ms: number) => wallClock(timeZone, ms) - ms;
  const before = wall - offset(wall - DAY);
  const after = wall - offset(wall + DAY);
  return (
    [before, after]
      .sort((a, b) => a - b)
      .find((ms) => wallClock(timeZone, ms) === wall) ?? before
  );
}

/** The posting hours from `from` until just before `to`, in order, each once. */
export function hoursBetween(
  { hours, timeZone }: { hours: readonly PostingHour[]; timeZone: string },
  from: number,
  to: number,
): number[] {
  const found = new Set<number>();
  // Midnight there. A day more on both sides: the range is not in days.
  const first = Math.floor(wallClock(timeZone, from) / DAY) * DAY - DAY;
  for (let day = first; day <= to + 2 * DAY; day += DAY) {
    const weekday = new Date(day).getUTCDay() || 7;
    for (const { time, days } of hours) {
      if (!days.includes(weekday)) continue;
      const [h, m] = time.split(":").map(Number) as [number, number];
      const at = instantOf(timeZone, day + (h * 60 + m) * 60_000);
      if (at >= from && at < to) found.add(at);
    }
  }
  return [...found].sort((a, b) => a - b);
}

export interface Going {
  /** Ready to go out by the Studio. */
  studio: PostingPlatform[];
  /** TikTok, and the channel's platforms without an account. */
  hand: Platform[];
  /** An account is there, and this is in the way. */
  stopped: { platform: PostingPlatform; what: Obstacle }[];
}

/**
 * Where a finished video goes. What stops one platform does not stop the others.
 * The channel's list decides (FR-PO-12): an account elsewhere gets nothing.
 */
export function whatGoes(video: {
  /** The channel's. */
  platforms: readonly Platform[];
  accounts: ReadonlyMap<Platform, AccountState>;
  durationMs: number | null;
  /** The film is broken (V14-7). */
  broken?: boolean;
  texts: readonly PostText[];
}): Going {
  const going: Going = { studio: [], hand: [], stopped: [] };
  for (const platform of PostingPlatform.options) {
    if (!video.platforms.includes(platform)) continue;
    const account = video.accounts.get(platform);
    if (!account) {
      going.hand.push(platform);
      continue;
    }
    const [what] = obstacles(platform, { ...video, account });
    if (what) going.stopped.push({ platform, what });
    else going.studio.push(platform);
  }
  if (video.platforms.includes("tiktok")) going.hand.push("tiktok");
  return going;
}
