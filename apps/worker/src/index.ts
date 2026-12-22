import { DEFAULT_AGENT_ORDER, type AgentId } from "@media/agents";

// The claim loop lands here in V1-09 (TRD §7, §10).
export const WORKER_RUNTIMES = ["macos-gpu", "linux-cpu"] as const;
export type WorkerRuntime = (typeof WORKER_RUNTIMES)[number];

/** Reads WORKER_RUNTIME; the container image defaults to linux-cpu (TRD §10.1). */
export function resolveRuntime(
  env: Record<string, string | undefined>,
): WorkerRuntime {
  const value = env.WORKER_RUNTIME ?? "linux-cpu";
  if (!(WORKER_RUNTIMES as readonly string[]).includes(value)) {
    throw new Error(
      `WORKER_RUNTIME must be one of ${WORKER_RUNTIMES.join(", ")}`,
    );
  }
  return value as WorkerRuntime;
}

export function defaultAgentOrder(): readonly AgentId[] {
  return DEFAULT_AGENT_ORDER;
}
