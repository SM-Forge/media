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
  defaultHandlers,
  noopHandlers,
  type HandlerRegistry,
  type JobContext,
  type JobHandler,
} from "./handlers.js";
export { jsonLog, silentLog, type Log } from "./log.js";
export { StudioClient, StudioError } from "./studio-client.js";
export {
  DEFAULT_USAGE_LIMIT_PAUSE_MS,
  Worker,
  type RunOutcome,
} from "./worker.js";

export function defaultAgentOrder(): readonly AgentId[] {
  return DEFAULT_AGENT_ORDER;
}
