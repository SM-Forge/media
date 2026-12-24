import {
  runWithFallback,
  type AgentRunner,
  type AgentTask,
} from "@media/agents";
import type { AgentId, ClaimedJob } from "@media/schema";
import { JobFailure, type JobContext } from "./handlers.js";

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
  /** The job it runs for; the `style` command has none. */
  ctx: Pick<JobContext, "signal" | "report"> | undefined,
  task: AgentTask<T>,
): Promise<{ output: T; agent: AgentId }> {
  const result = await runWithFallback(order, runners, {
    ...task,
    signal: ctx?.signal,
    onAgent: (agent) => ctx?.report({ phase: "working", agent }),
  });
  if (result.ok) return { output: result.output, agent: result.agent };
  if (result.reason === "usage_limit")
    throw new JobFailure(
      "usage_limit",
      `every agent reached its usage limit (last: ${result.agent})`,
      result.resetsAt,
    );
  throw new JobFailure(result.reason, `${result.agent}: ${result.detail}`);
}

/**
 * On a retry, tells the agent why its previous answer was refused (FR-SB-1),
 * so the next attempt can fix it instead of repeating it.
 */
export function withLastFailure(
  prompt: string,
  job: Pick<ClaimedJob, "lastFailure">,
): string {
  if (!job.lastFailure) return prompt;
  return `${prompt}\n\nYour previous answer was refused for this reason; fix it:\n${job.lastFailure}`;
}
