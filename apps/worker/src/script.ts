import {
  freshScriptFor,
  ScriptInput,
  ScriptOutput,
  sumsSaid,
  type ClaimedJob,
  type CompleteRequest,
} from "@media/schema";
import { runAgent, withLastFailure, type Runners } from "./agent.js";
import { inPhase, validInput, type JobContext } from "./handlers.js";
import { scriptPrompt, scriptReview } from "./prompts/script.js";

export const SCRIPT_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * The `script` job (TRD §7, PRD FR-SC-1…7): two agent runs, no tools at all.
 * The script must meet the rules for this input (its story, timing budgets,
 * one language, numbers from the brief) and not repeat the channel's last
 * videos (FR-SC-4). The agent then reads it again as a viewer, once, and is
 * told what breaks a rule (FR-SC-7). When that second reading fails, a first
 * version that keeps the rules stands; otherwise the job fails and is retried.
 */
export function scriptHandler(runners: Runners) {
  return async (job: ClaimedJob, ctx: JobContext): Promise<CompleteRequest> => {
    const input = validInput(ScriptInput.safeParse(job.input), "script");
    const rules = freshScriptFor(input);
    const ask = (
      prompt: string,
      outputSchema: typeof ScriptOutput,
      stage: JobContext,
    ) =>
      runAgent(runners, input.agentOrder, stage, {
        kind: "script",
        prompt,
        cwd: ctx.workdir,
        outputSchema,
        timeoutMs: SCRIPT_TIMEOUT_MS,
      });
    const prompt = withLastFailure(scriptPrompt(input), job);
    const first = await ask(prompt, ScriptOutput, ctx);
    const broken =
      rules.safeParse(first.output).error?.issues.map((i) => i.message) ?? [];
    ctx.report({ phase: "reviewing" });
    const { output } = await ask(
      scriptReview(prompt, first.output, broken),
      rules,
      inPhase(ctx, "reviewing"),
    ).catch((error: unknown) => {
      ctx.signal.throwIfAborted();
      if (broken.length > 0) throw error;
      return first;
    });
    return { output: { ...output, sums: sumsSaid(output) }, assetIds: [] };
  };
}
