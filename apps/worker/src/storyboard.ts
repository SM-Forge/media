import { catalogueForAgent, completeProps, resolveScene } from "@media/scenes";
import {
  readStoryboard,
  storyboardAnswerFor,
  StoryboardInput,
  type ClaimedJob,
  type CompleteRequest,
  type ReadStoryboard,
  type StoryboardAnswer,
} from "@media/schema";
import { runAgent, withLastFailure, type Runners } from "./agent.js";
import { withDrawings, type DrawingTools } from "./drawing.js";
import {
  inPhase,
  JobFailure,
  validInput,
  type JobContext,
} from "./handlers.js";
import {
  storyboardCorrection,
  storyboardPrompt,
  type BoardSheet,
} from "./prompts/storyboard.js";
import { boardSheets, visualPictures } from "./storyboard-pictures.js";

/** Per run. */
export const STORYBOARD_TIMEOUT_MS = 15 * 60 * 1000;
/**
 * The plan, two corrections before it can be drawn, a look at its pictures,
 * and one more: what the look made better is not lost for a slip.
 */
export const STORYBOARD_RUNS = 5;
/** After this many, a plan that only stands still a little too long is good enough. */
const PATIENCE = 3;

/** Every scene can be drawn: it exists and its props are its own. */
const drawable = ({ composed }: ReadStoryboard): boolean =>
  composed.storyboard.scenes.every(
    (s) => resolveScene(s.scene)?.propsSchema.safeParse(s.props).success,
  );

/**
 * The `storyboard` job (TRD §7, PRD FR-SB-1, FR-SB-2, FR-SB-7; ADR-M10). The
 * agent sees the scenes and the research's pictures, and says which scene
 * comes on which word. Its plan is read against every rule on a guess of the
 * voice, and it looks at stills of it, once; then it corrects it. A plan that
 * still breaks a rule fails the attempt: the Studio retries it, telling the
 * agent why, then shows the failure at the gate. The drawings it asks for are
 * made last (FR-SB-6); one that fails never fails the step.
 */
export function storyboardHandler(runners: Runners, tools?: DrawingTools) {
  return async (job: ClaimedJob, ctx: JobContext): Promise<CompleteRequest> => {
    const input = validInput(
      StoryboardInput.safeParse(job.input),
      "storyboard",
    );
    const { avatar, presenter } = input;
    const catalogue = catalogueForAgent(undefined, { avatar, presenter });
    if (tools && input.visuals.length > 0) ctx.report({ phase: "collecting" });
    const pictures = tools ? await visualPictures(input, tools, ctx) : [];
    const prompt = withLastFailure(
      storyboardPrompt(input, catalogue, pictures),
      job,
    );
    const ask = async (
      text: string,
      sheets: readonly BoardSheet[],
      stage: JobContext,
    ): Promise<[StoryboardAnswer, ReadStoryboard]> => {
      const { output } = await runAgent(runners, input.agentOrder, stage, {
        kind: "storyboard",
        prompt: text,
        cwd: ctx.workdir,
        images: [...pictures, ...sheets].map((p) => p.file),
        outputSchema: storyboardAnswerFor(input),
        timeoutMs: STORYBOARD_TIMEOUT_MS,
      });
      const read = readStoryboard(output, input, {
        resolve: resolveScene,
        complete: completeProps,
      });
      return [output, read];
    };

    let [answer, read] = await ask(prompt, [], ctx);
    let usable = read.broken.length === 0 ? read : undefined;
    let looked = false;
    for (let run = 2; run <= STORYBOARD_RUNS; run += 1) {
      const problems = [...read.broken, ...read.weak].map((i) => i.message);
      const look = !looked && tools && drawable(read);
      if (!look && read.broken.length === 0)
        if (problems.length === 0 || run > PATIENCE) break;
      let sheets: BoardSheet[] = [];
      if (look) {
        looked = true;
        ctx.report({ phase: "reviewing" });
        // Without its stills, a plan is still read against the rules.
        sheets = await boardSheets(
          read.composed.storyboard,
          input,
          tools,
          ctx,
        ).catch(() => {
          ctx.signal.throwIfAborted();
          return [];
        });
        if (sheets.length === 0 && problems.length === 0) break;
      }
      try {
        [answer, read] = await ask(
          storyboardCorrection(prompt, {
            previous: answer,
            problems,
            remarks: read.remarks.map((i) => i.message),
            sheets,
          }),
          sheets,
          inPhase(ctx, "reviewing"),
        );
      } catch (error) {
        ctx.signal.throwIfAborted();
        // A plan that can be shown is not paid for twice, because a limit or
        // an error came during its last corrections.
        if (usable && !look) break;
        throw error;
      }
      if (read.broken.length === 0) usable = read;
    }
    // A correction that broke something never takes the place of what worked.
    if (!usable)
      throw new JobFailure(
        "invalid_output",
        read.broken.map((i) => i.message).join("; "),
      );
    const { output, untouched } = usable;
    const plan = await withDrawings(
      runners,
      input,
      output.plan,
      ctx,
      tools,
      untouched,
    );
    return { output: { ...output, plan }, assetIds: [] };
  };
}
