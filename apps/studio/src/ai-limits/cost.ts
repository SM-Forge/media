import { LIMIT_INTERVAL, type AgentId, type AiLimits } from "@media/schema";
import { INITIAL_COSTS, type Cost, type VideoCosts } from "./decision.js";

export interface Production {
  start: number;
  end: number;
  agent: AgentId;
}

/** Samples and productions are newest first. Only use close bookends in
 * the same windows. Never attribute a reset or another Studio film to one film. */
function measure(
  { start, end, agent }: Production,
  history: AiLimits[],
): Cost | undefined {
  const before = history.find((r) => (r[agent]?.at ?? Infinity) <= start)?.[
    agent
  ];
  // Claude reports while making the pack, before its job completes.
  const finalRun =
    agent === "claude-cli"
      ? history.find(
          (r) => r[agent] && r[agent].at >= start && r[agent].at <= end,
        )?.[agent]
      : undefined;
  const after =
    finalRun ?? history.findLast((r) => (r[agent]?.at ?? 0) >= end)?.[agent];
  if (
    !before ||
    !after ||
    start - before.at > 2 * LIMIT_INTERVAL ||
    Math.abs(after.at - end) > 2 * LIMIT_INTERVAL ||
    before.week.reset !== after.week.reset ||
    before.fiveHours.reset !== after.fiveHours.reset
  )
    return;
  const fiveHours = after.fiveHours.used - before.fiveHours.used;
  const week = after.week.used - before.week.used;
  if (fiveHours > 0 && week > 0) return { fiveHours, week };
}

/** The account is shared. Wait for three samples, then take the upper
 * median of up to five so a single expensive session cannot set the price. */
export function videoCosts(
  history: AiLimits[],
  videos: Production[],
): VideoCosts {
  function estimate(id: AgentId): Cost {
    const samples = videos
      .filter((v) => v.agent === id)
      .map((v) => measure(v, history))
      .filter((v): v is Cost => !!v)
      .slice(0, 5);
    if (samples.length < 3) return INITIAL_COSTS[id];
    const median = (key: keyof Cost) =>
      samples.map((v) => v[key]).sort((a, b) => a - b)[
        Math.floor(samples.length / 2)
      ]!;
    return { fiveHours: median("fiveHours"), week: median("week") };
  }
  return {
    "claude-cli": estimate("claude-cli"),
    "codex-cli": estimate("codex-cli"),
  };
}
