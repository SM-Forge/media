import type { Runners } from "./agent.js";
import type { HandlerRegistry } from "./handlers.js";
import { researchHandler } from "./research.js";

/** The production handlers; each pipeline task adds its job kind here (V1-14 onwards). */
export function createHandlers(runners: Runners): HandlerRegistry {
  return { research: researchHandler(runners) };
}
