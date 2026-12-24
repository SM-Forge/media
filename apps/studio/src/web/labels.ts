import type { AgentId, Step } from "@media/schema";

// The words every page uses for the same thing.

export const STEP_STATUS_LABELS: Record<Step["status"], string> = {
  pending: "Pending",
  running: "Running",
  waiting_owner: "Waiting for you",
  approved: "Approved",
  failed: "Failed",
  paused_usage_limit: "Paused (usage limit)",
  stale: "Stale",
};

export const FAILURE_LABELS: Record<
  NonNullable<Step["failure"]>["reason"],
  string
> = {
  usage_limit: "every agent reached its usage limit",
  invalid_output: "the output did not meet the rules",
  timeout: "it took too long",
  error: "an error",
  cancelled: "you stopped it",
};

export const AGENT_LABELS: Record<AgentId, string> = {
  "claude-cli": "Claude",
  "codex-cli": "Codex",
};
