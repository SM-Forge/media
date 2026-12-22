import type { AgentId } from "@media/schema";

// AgentRunner and its adapters land here in V1-08 (TRD §4.1).
export { AGENT_IDS, type AgentId } from "@media/schema";

/** Default fallback order when a channel sets none (TRD §4.1). */
export const DEFAULT_AGENT_ORDER: readonly AgentId[] = [
  "claude-cli",
  "codex-cli",
];
