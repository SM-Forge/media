// Usage-limit detection (TRD §4.1): every pattern lives in this file, and
// the agent tests check them against recorded and reconstructed CLI outputs.

/** Messages the CLIs print when a subscription limit is reached. */
export const USAGE_LIMIT_PATTERNS: readonly RegExp[] = [
  /(?:usage|rate) limit reached/i, // claude: "Claude AI usage limit reached|<epoch seconds>"
  /hit your (usage |session |weekly )?limit/i, // claude, codex: "You've hit your usage limit…"
  /\b(5-hour|session|weekly|daily) limit reached/i, // claude: "5-hour limit reached ∙ resets 3pm"
  /usage_limit_reached/i, // codex error type
  /rate[_ ]limit[_ ]exceeded|too many requests|\b429\b/i,
];

export interface UsageLimit {
  /** ISO time the limit resets, when the CLI says so. */
  resetsAt?: string;
}

/** Returns the usage limit found in a CLI's output, or undefined. */
export function detectUsageLimit(
  text: string,
  now: Date = new Date(),
  resetFromEvent?: () => string | undefined,
): UsageLimit | undefined {
  if (!USAGE_LIMIT_PATTERNS.some((p) => p.test(text))) return undefined;
  const resetsAt = resetFromEvent?.() ?? parseResetsAt(text, now);
  return resetsAt ? { resetsAt } : {};
}

function parseResetsAt(text: string, now: Date): string | undefined {
  // "usage limit reached|1767225600"
  const epoch = /limit reached\|(\d{10})\b/i.exec(text);
  if (epoch) return new Date(Number(epoch[1]) * 1000).toISOString();
  // "try again in 2 hours 13 minutes" / "in 45 minutes" / "in 3 days"
  const relative =
    /try again in\s+((?:\d+\s*(?:days?|hours?|minutes?|seconds?|d|h|m|s)\b[\s,and]*)+)/i.exec(
      text,
    );
  if (relative) {
    const units: Record<string, number> = { d: 86_400, h: 3_600, m: 60, s: 1 };
    let seconds = 0;
    for (const [, n, unit] of relative[1]!.matchAll(/(\d+)\s*([dhms])/gi))
      seconds += Number(n) * units[unit!.toLowerCase()]!;
    const reset = new Date(now.getTime() + seconds * 1000);
    if (seconds > 0 && Number.isFinite(reset.getTime()))
      return reset.toISOString();
  }
  // "resetsAt":"2027-01-01T15:00:00Z" in structured errors
  const iso = /resets?_?at["':\s]+(\d{4}-\d{2}-\d{2}T[\d:.]+Z)/i.exec(text);
  if (iso && Number.isFinite(Date.parse(iso[1]!)))
    return new Date(iso[1]!).toISOString();
  for (const line of text.split("\n")) {
    const reset = parseClaudeClock(line.trimEnd(), now);
    if (reset) return reset;
  }
  return undefined;
}

const DAY_MS = 86_400_000;
const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
const CLAUDE_RESET = /\bresets (?:([a-z]{3,9}) (\d{1,2})(?: at |, ))?/i;
const CLAUDE_CLOCK =
  /^(\d{1,2})(?::(\d{2}))? ?(am|pm)(?: \(([a-z][\w+/-]{0,63})\))?$/i;

/** Express a zoned wall clock as milliseconds on a UTC calendar. */
function wallClock(format: Intl.DateTimeFormat, instant: number): number {
  const parts = Object.fromEntries(
    format
      .formatToParts(instant)
      .map(({ type, value }) => [type, Number(value)]),
  );
  return Date.UTC(
    parts.year!,
    parts.month! - 1,
    parts.day!,
    parts.hour!,
    parts.minute!,
  );
}

/** Find the first real occurrence of a wall time strictly after now. */
function nextOccurrence(
  format: Intl.DateTimeFormat,
  wall: number,
  now: number,
): number | undefined {
  // Sample both sides of any offset change. Round-trip to reject a skipped
  // time and distinguish the two occurrences when clocks go back.
  return [wall - DAY_MS, wall + DAY_MS]
    .map((sample) => wall - (wallClock(format, sample) - sample))
    .sort((a, b) => a - b)
    .find((instant) => instant > now && wallClock(format, instant) === wall);
}

function parseClaudeClock(line: string, now: Date): string | undefined {
  const resetPrefix = CLAUDE_RESET.exec(line);
  if (!resetPrefix) return undefined;
  const clock = CLAUDE_CLOCK.exec(
    line.slice(resetPrefix.index + resetPrefix[0].length),
  );
  if (!clock) return undefined;
  const [, hoursText, minutesText, period, zone] = clock;
  const hour = Number(hoursText);
  const minute = Number(minutesText ?? 0);
  if (hour < 1 || hour > 12 || minute > 59) return undefined;
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
    });
  } catch {
    return undefined;
  }
  const localNow = wallClock(format, now.getTime());
  const today = new Date(localNow);
  const year = today.getUTCFullYear();
  const name = resetPrefix[1]?.toLowerCase();
  const month = name
    ? MONTHS.findIndex((m) => m === name || m.slice(0, 3) === name)
    : today.getUTCMonth();
  const day = Number(resetPrefix[2] ?? today.getUTCDate());
  const hours = (hour % 12) + (period?.toLowerCase() === "pm" ? 12 : 0);
  const wall = Date.UTC(year, month, day, hours, minute);
  if (month < 0 || new Date(wall).getUTCMonth() !== month) return undefined;
  const reset = nextOccurrence(format, wall, now.getTime());
  if (reset !== undefined) return new Date(reset).toISOString();
  if (wall > localNow) return undefined;
  const nextWall = name
    ? Date.UTC(year + 1, month, day, hours, minute)
    : wall + DAY_MS;
  // A year rollover is credible for a weekly limit only within one week.
  if (nextWall - localNow > 7 * DAY_MS) return undefined;
  const nextReset = nextOccurrence(format, nextWall, now.getTime());
  return nextReset === undefined
    ? undefined
    : new Date(nextReset).toISOString();
}
