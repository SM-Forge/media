import { catalogueForAgent, resolveScene } from "@media/scenes";
import {
  StoryboardInput,
  storyboardAgentOutputFor,
  type ClaimedJob,
  type CompleteRequest,
} from "@media/schema";
import { runAgent, withLastFailure, type Runners } from "./agent.js";
import { withDrawings, type DrawingTools } from "./drawing.js";
import { validInput, type JobContext } from "./handlers.js";
import { storyboardPrompt } from "./prompts/storyboard.js";

export const STORYBOARD_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * The `storyboard` job (TRD §7, PRD FR-SB-1, FR-SB-2; ADR-M10): one agent
 * run, no tools, with the scene catalogue. The plan must use library scenes
 * within their bounds and with valid props, and follow the script; otherwise
 * the attempt fails as invalid output. The Studio retries it twice, telling
 * the agent why, then shows the failure at the gate. The drawings the plan
 * asks for are made next (FR-SB-6); one that fails never fails the step.
 */
export function storyboardHandler(runners: Runners, drawing?: DrawingTools) {
  return async (job: ClaimedJob, ctx: JobContext): Promise<CompleteRequest> => {
    const input = validInput(
      StoryboardInput.safeParse(job.input),
      "storyboard",
    );
    const catalogue = catalogueForAgent(undefined, {
      avatar: input.avatar,
      presenter: input.presenter,
    });
    const { output } = await runAgent(runners, input.agentOrder, ctx, {
      kind: "storyboard",
      prompt: withLastFailure(storyboardPrompt(input, catalogue), job),
      cwd: ctx.workdir,
      outputSchema: storyboardAgentOutputFor(
        input,
        resolveScene,
        catalogue.map((c) => c.props),
      ),
      timeoutMs: STORYBOARD_TIMEOUT_MS,
    });
    const plan = await withDrawings(runners, input, output.plan, ctx, drawing);
    return { output: { ...output, plan }, assetIds: [] };
  };
}
