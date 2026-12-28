import type { AgentId } from "@media/schema";

// AgentRunner (TRD §4.1): the only way the project calls an LLM, through the
// `claude` and `codex` CLIs on subscriptions (ADR-0001). No API keys, no SDKs.
export { AGENT_IDS, type AgentId } from "@media/schema";
export {
  claudeActivity,
  codexActivity,
  type AgentActivity,
} from "./activity.js";
export { ClaudeCliRunner, claudeArgs } from "./claude.js";
export { CodexCliRunner, codexArgs } from "./codex.js";
export { runWithFallback } from "./fallback.js";
export { cliJsonSchema } from "./json-schema.js";
export {
  cliEnv,
  execProcess,
  withSignal,
  type Exec,
  type ProcessRequest,
  type ProcessResult,
} from "./process.js";
export type {
  AgentResult,
  AgentRunner,
  AgentTask,
  AgentUsage,
} from "./types.js";
export {
  USAGE_LIMIT_PATTERNS,
  detectUsageLimit,
  type UsageLimit,
} from "./usage-limit.js";

/** Default fallback order when a channel sets none (TRD §4.1). */
export const DEFAULT_AGENT_ORDER: readonly AgentId[] = [
  "claude-cli",
  "codex-cli",
];
export { readAiLimits } from "./limits.js";
