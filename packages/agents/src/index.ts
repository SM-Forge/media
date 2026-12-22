// AgentRunner and its adapters land here in V1-08 (TRD §4.1).
export const AGENT_IDS = ["claude-cli", "codex-cli"] as const;
export type AgentId = (typeof AGENT_IDS)[number];

/** Default fallback order when a channel sets none (TRD §4.1). */
export const DEFAULT_AGENT_ORDER: readonly AgentId[] = [
  "claude-cli",
  "codex-cli",
];
