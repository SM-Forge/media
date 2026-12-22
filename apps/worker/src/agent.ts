import {
  runWithFallback,
  type AgentRunner,
  type AgentTask,
} from "@media/agents";
import type { AgentId } from "@media/schema";
import { JobFailure } from "./handlers.js";

export type Runners = Partial<Record<AgentId, AgentRunner>>;

/**
 * Runs an agent task in the channel's fallback order (TRD §4.1) and returns
 * its validated output, or throws the JobFailure the Studio expects: a usage
 * limit pauses the step until `resetsAt`, anything else counts as a failed
 * attempt.
 */
export async function runAgent<T>(
  runners: Runners,
  order: readonly AgentId[],
  task: AgentTask<T>,
): Promise<{ output: T; agent: AgentId }> {
  const result = await runWithFallback(order, runners, task);
  if (result.ok) return { output: result.output, agent: result.agent };
  if (result.reason === "usage_limit")
    throw new JobFailure(
      "usage_limit",
      `every agent reached its usage limit (last: ${result.agent})`,
      result.resetsAt,
    );
  throw new JobFailure(result.reason, `${result.agent}: ${result.detail}`);
}
