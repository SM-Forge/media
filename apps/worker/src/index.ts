import { DEFAULT_AGENT_ORDER, type AgentId } from "@media/agents";

export {
  WORKER_RUNTIMES,
  loadConfig,
  resolveRuntime,
  type WorkerConfig,
  type WorkerRuntime,
} from "./config.js";
export {
  JobFailure,
  noopHandlers,
  type HandlerRegistry,
  type JobContext,
  type JobHandler,
} from "./handlers.js";
export { runAgent, withLastFailure, type Runners } from "./agent.js";
export { jsonLog, silentLog, type Log } from "./log.js";
export { researchPrompt } from "./prompts/research.js";
export { createHandlers } from "./registry.js";
export { RESEARCH_TIMEOUT_MS, researchHandler } from "./research.js";
export { scriptPrompt } from "./prompts/script.js";
export { SCRIPT_TIMEOUT_MS, scriptHandler } from "./script.js";
export { storyboardPrompt } from "./prompts/storyboard.js";
export { STORYBOARD_TIMEOUT_MS, storyboardHandler } from "./storyboard.js";
export { StudioClient, StudioError } from "./studio-client.js";
export {
  DEFAULT_USAGE_LIMIT_PAUSE_MS,
  Worker,
  type RunOutcome,
} from "./worker.js";

export function defaultAgentOrder(): readonly AgentId[] {
  return DEFAULT_AGENT_ORDER;
}
