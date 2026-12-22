// Usage-limit detection (TRD §4.1): every pattern lives in this file, and
// test/usage-limit.test.ts checks them against recorded CLI outputs.

/** Messages the CLIs print when a subscription limit is reached. */
export const USAGE_LIMIT_PATTERNS: readonly RegExp[] = [
  /usage limit reached/i, // claude: "Claude AI usage limit reached|<epoch seconds>"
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
): UsageLimit | undefined {
  if (!USAGE_LIMIT_PATTERNS.some((p) => p.test(text))) return undefined;
  const resetsAt = parseResetsAt(text, now);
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
    if (seconds > 0)
      return new Date(now.getTime() + seconds * 1000).toISOString();
  }
  // "resetsAt":"2027-01-01T15:00:00Z" in structured errors
  const iso = /resets?_?at["':\s]+(\d{4}-\d{2}-\d{2}T[\d:.]+Z)/i.exec(text);
  if (iso) return new Date(iso[1]!).toISOString();
  return undefined;
}
