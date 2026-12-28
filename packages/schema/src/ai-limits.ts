import { z } from "zod";

export const AI_LIMITS_HEADER = "x-read-ai-limits";
export const CLAUDE_PROBE_HEADER = "x-probe-claude";
export const PROBE_INTERVAL = 30 * 60_000;
export const LIMIT_INTERVAL = 3 * 60_000;
const instant = z.int().positive();
const windowUsage = z.object({
  used: z.number().min(0).max(100),
  reset: instant.nullable(),
});

/** Percent used, times in Unix milliseconds. An unused window may have no reset yet. */
export const AiReading = z
  .object({
    at: instant,
    fiveHours: windowUsage,
    week: windowUsage,
  })
  .refine(({ at, fiveHours, week }) =>
    [fiveHours, week].every(({ used, reset }, i) =>
      reset === null
        ? used === 0
        : reset > at && reset <= at + (i ? 168 : 5) * 3600000 + 60000,
    ),
  );
export type AiReading = z.infer<typeof AiReading>;

export const AiLimits = z.object({
  checkedAt: instant,
  "claude-cli": AiReading.nullable().catch(null).optional(),
  "codex-cli": AiReading.nullable().catch(null).optional(),
});
export type AiLimits = z.infer<typeof AiLimits>;

export function freshReading(
  value: unknown,
  now: number,
  maxAge = 2 * LIMIT_INTERVAL,
): AiReading | null {
  const r = AiReading.safeParse(value).data;
  return r &&
    r.at <= now &&
    now - r.at < maxAge &&
    (r.fiveHours.reset ?? Infinity) > now &&
    (r.week.reset ?? Infinity) > now
    ? r
    : null;
}

/** A normal Claude run or the planner's one probe covers the next half hour. */
export function freshClaude(value: unknown, now: number) {
  return freshReading(value, now, PROBE_INTERVAL);
}
