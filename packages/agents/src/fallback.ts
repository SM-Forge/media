import type { AgentId } from "@media/schema";
import type { AgentResult, AgentRunner, AgentTask } from "./types.js";

/**
 * TRD §4.1: try the agents in the channel's order. A usage limit moves on to
 * the next agent; any other result is final. When every agent is limited, the
 * result is a usage limit that resets at the earliest known time, so the job
 * can pause until then (paused_usage_limit).
 */
export async function runWithFallback<T>(
  order: readonly AgentId[],
  runners: Partial<Record<AgentId, AgentRunner>>,
  task: AgentTask<T>,
): Promise<AgentResult<T>> {
  const limited: { agent: AgentId; resetsAt?: string }[] = [];
  for (const id of order) {
    const runner = runners[id];
    if (!runner) continue;
    task.signal?.throwIfAborted();
    task.onAgent?.(id, limited.at(-1)?.agent);
    const result = await runner.run(task);
    if (result.ok || result.reason !== "usage_limit") return result;
    limited.push({
      agent: result.agent,
      ...(result.resetsAt ? { resetsAt: result.resetsAt } : {}),
    });
  }
  if (limited.length === 0) {
    return {
      ok: false,
      reason: "error",
      agent: order[0] ?? "claude-cli",
      detail: "no agent available for this channel",
    };
  }
  const known = limited
    .filter((l) => l.resetsAt)
    .sort((a, b) => a.resetsAt!.localeCompare(b.resetsAt!));
  const earliest = known[0];
  return earliest
    ? {
        ok: false,
        reason: "usage_limit",
        agent: earliest.agent,
        resetsAt: earliest.resetsAt!,
      }
    : { ok: false, reason: "usage_limit", agent: limited[0]!.agent };
}
