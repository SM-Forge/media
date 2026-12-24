import {
  freshScriptFor,
  ScriptInput,
  type ClaimedJob,
  type CompleteRequest,
} from "@media/schema";
import { runAgent, withLastFailure, type Runners } from "./agent.js";
import { validInput, type JobContext } from "./handlers.js";
import { scriptPrompt } from "./prompts/script.js";

export const SCRIPT_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * The `script` job (TRD §7, PRD FR-SC-1…3): one agent run, no tools at all.
 * The answer must meet the script rules for this input (its story, timing
 * budgets, one language, numbers from the brief) and not repeat the channel's
 * last videos (FR-SC-4); otherwise the run fails
 * as invalid output and is retried.
 */
export function scriptHandler(runners: Runners) {
  return async (job: ClaimedJob, ctx: JobContext): Promise<CompleteRequest> => {
    const input = validInput(ScriptInput.safeParse(job.input), "script");
    const { output } = await runAgent(runners, input.agentOrder, ctx, {
      kind: "script",
      prompt: withLastFailure(scriptPrompt(input), job),
      cwd: ctx.workdir,
      outputSchema: freshScriptFor(input),
      timeoutMs: SCRIPT_TIMEOUT_MS,
    });
    return { output, assetIds: [] };
  };
}
