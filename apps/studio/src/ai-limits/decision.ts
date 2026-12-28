import {
  AGENT_IDS,
  freshClaude,
  DEFAULT_AUTOPILOT_FOR_ALL,
  freshReading,
  type AgentId,
  type AiLimits,
  type AiReading,
} from "@media/schema";

export interface Cost {
  fiveHours: number;
  week: number;
}
export type VideoCosts = Record<AgentId, Cost>;
/** Percent of each window. Round the extra 1+ point thumbnail up. */
export const INITIAL_COSTS: VideoCosts = {
  "claude-cli": { fiveHours: 19 + 2, week: 2 },
  "codex-cli": { fiveHours: 29, week: 4 },
};
export interface Budget {
  limits: AiLimits | null;
  costs: VideoCosts;
  weekShare: number;
  /** Existing queue pause when all agents were exhausted. */
  pausedUntil: number | null;
}
export type Fit =
  | { reason: "fits" | "only fits"; agent: AgentId }
  | { reason: "from"; from: number }
  | { reason: "not known" | "over budget" };

/** For automatic starts only. A reset is a time to check again, never permission to start. */
export function videoFits(
  { limits, costs, pausedUntil, weekShare: configured }: Budget,
  now: number,
  weekShare = configured ?? DEFAULT_AUTOPILOT_FOR_ALL.weekShare,
  order: readonly AgentId[] = AGENT_IDS,
): Fit {
  if (
    !limits ||
    !Number.isFinite(weekShare) ||
    weekShare < 0 ||
    weekShare > 100 ||
    !Number.isFinite(now)
  )
    return { reason: "not known" };
  const fits: AgentId[] = [];
  let from = Infinity;
  for (const id of order) {
    const r =
      id === "claude-cli"
        ? freshClaude(limits[id], now)
        : freshReading(limits[id], now);
    if (!r) return { reason: "not known" };
    const cost = costs[id];
    if (cost.week > weekShare || cost.fiveHours > 100) continue;
    const wait = Math.max(pausedUntil ?? 0, resetNeeded(r, cost, weekShare));
    if (wait <= now) fits.push(id);
    else from = Math.min(from, wait);
  }
  if (fits[0])
    return {
      reason: fits.length < order.length ? "only fits" : "fits",
      agent: fits[0],
    };
  return Number.isFinite(from)
    ? { reason: "from", from }
    : { reason: "over budget" };
}

/**
 * An old reading that said "used up" still holds until that window begins anew:
 * what is used only grows. So who looks sees no gap between two readings.
 */
export function stillUsedUp(
  r: AiReading | null | undefined,
  cost: Cost,
  weekShare: number,
  now: number,
): AiReading | null {
  if (!r || r.at > now) return null;
  const since = (w: AiReading["week"]) =>
    w.reset !== null && w.reset <= now ? { used: 0, reset: null } : w;
  const its = { at: now, fiveHours: since(r.fiveHours), week: since(r.week) };
  const until = resetNeeded(its, cost, weekShare);
  return until > now && Number.isFinite(until) ? its : null;
}

function resetNeeded(r: AiReading, cost: Cost, weekShare: number) {
  return Math.max(
    r.week.used + cost.week > weekShare ? (r.week.reset ?? Infinity) : 0,
    r.fiveHours.used + cost.fiveHours > 100
      ? (r.fiveHours.reset ?? Infinity)
      : 0,
  );
}
