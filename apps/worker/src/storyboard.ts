import { isDeepStrictEqual } from "node:util";
import { catalogueForAgent, completeProps, resolveScene } from "@media/scenes";
import {
  DEFAULT_AGENT_CHOICES,
  isDrawing,
  readStoryboard,
  storyboardAnswerFor,
  StoryboardInput,
  storyboardRevision,
  undrawn,
  UnusableStoryboardRevision,
  type ClaimedJob,
  type CompleteRequest,
  type Effort,
  type ReadStoryboard,
  type StoryboardRevision,
} from "@media/schema";
import {
  runAgent,
  withLastFailure,
  type Runners,
  type StoryboardRunWay,
} from "./agent.js";
import { canKeepDrawing, withDrawings, type DrawingTools } from "./drawing.js";
import {
  inPhase,
  JobFailure,
  validInput,
  type JobContext,
} from "./handlers.js";
import {
  storyboardCorrection,
  storyboardPrompt,
  storyboardRevisionPrompt,
  type BoardSheet,
} from "./prompts/storyboard.js";
import { planInParts } from "./storyboard-parts.js";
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

/** How the first plan is written: by one run, or as an outline and then groups of scenes (V12-68). */
export const STORYBOARD_WAYS = ["whole", "parts"] as const;
export type StoryboardWay = (typeof STORYBOARD_WAYS)[number];

/** How the first plan came, for the log: what compares the ways, with the line of each run. */
export interface StoryboardReport {
  way: StoryboardWay;
  /** From the first run of the agent on, what was given up included. */
  seconds: number;
  /** Why the parts were not used: the whole plan is asked for instead. */
  unusable?: string;
}

export interface StoryboardOptions {
  /** WORKER_STORYBOARD; `whole` when absent. */
  way?: StoryboardWay;
  /** WORKER_STORYBOARD_CORRECTION_EFFORT; the one of the first plan when absent. */
  correctionEffort?: Effort | undefined;
  say?: (report: StoryboardReport) => void;
}

/** The job as its corrections see it. */
function correcting(ctx: JobContext, effort: Effort | undefined): JobContext {
  const stage = inPhase(ctx, "reviewing");
  if (!effort) return stage;
  const agents = ctx.agents ?? DEFAULT_AGENT_CHOICES;
  const { "claude-cli": claude, "codex-cli": codex } = agents.storyboard;
  return {
    ...stage,
    agents: {
      ...agents,
      storyboard: {
        "claude-cli": { ...claude, effort },
        "codex-cli": { ...codex, effort },
      },
    },
  };
}

/** Every scene can be drawn: it exists and its props are its own. */
const drawable = ({ composed }: ReadStoryboard): boolean =>
  composed.storyboard.scenes.every(
    (s) => resolveScene(s.scene)?.propsSchema.safeParse(s.props).success,
  );

/** Studio sends the earlier plan with drawings stripped from its scene props. */
function ownerRevision(input: StoryboardInput): StoryboardRevision | undefined {
  const previous = storyboardRevision(input.comment);
  if (!previous?.plan.look) return undefined;
  const untouched: string[] = [];
  const required: string[] = [];
  previous.plan.scenes.forEach((s, i) => {
    if (!isDrawing(s.scene)) return;
    const ids = canKeepDrawing(input, previous.plan, i) ? untouched : required;
    ids.push(s.id);
  });
  return { previous, untouched, required };
}

/**
 * The `storyboard` job (TRD §7, PRD FR-SB-1, FR-SB-2, FR-SB-7; ADR-M10). The
 * agent sees the scenes and the research's pictures, and says which scene
 * comes on which word. Its plan is read against every rule on a guess of the
 * voice, and it looks at stills of it, once; then it corrects it. A plan that
 * still breaks a rule fails the attempt: the Studio retries it, telling the
 * agent why, then shows the failure at the gate. The drawings it asks for are
 * made last (FR-SB-6); one that fails never fails the step. A Studio that says
 * `drawsApart` gets the plan first, and makes each drawing a job (V12-62).
 * With the way `parts`, the first plan is an outline and then groups of scenes
 * written at once (V12-68); all that follows is the same.
 */
export function storyboardHandler(
  runners: Runners,
  tools?: DrawingTools,
  { way = "whole", correctionEffort, say }: StoryboardOptions = {},
) {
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
    let calls = 0;
    let fellBack = false;
    const ask = async (
      text: string,
      sheets: readonly BoardSheet[],
      stage: JobContext,
      revision?: StoryboardRevision,
      runWay: StoryboardRunWay = "whole",
    ): Promise<ReadStoryboard> => {
      const once = async (
        instructions: string,
        scoped?: StoryboardRevision,
      ) => {
        calls += 1;
        const { output } = await runAgent(runners, input.agentOrder, stage, {
          kind: "storyboard",
          way: runWay,
          prompt: `${text}\n\n${instructions}`,
          cwd: ctx.workdir,
          images: [...pictures, ...sheets].map((p) => p.file),
          outputSchema: storyboardAnswerFor(input, !!scoped),
          ...(scoped && {
            previousSceneCount: scoped.previous.plan.scenes.length,
          }),
          timeoutMs: STORYBOARD_TIMEOUT_MS,
        });
        const read = readStoryboard(
          output,
          input,
          {
            resolve: resolveScene,
            complete: completeProps,
          },
          scoped,
        );
        if (
          scoped &&
          output.scenes[0]?.id &&
          read.affected.length === 0 &&
          !output.scenes.some(
            (s) =>
              s.id &&
              isDrawing(s.scene) &&
              (s.redraw === true || scoped.required.includes(s.id)),
          ) &&
          isDeepStrictEqual(
            read.output.plan.scenes,
            scoped.previous.plan.scenes,
          ) &&
          isDeepStrictEqual(new Set(read.untouched), new Set(scoped.untouched))
        )
          throw new UnusableStoryboardRevision(
            "the answer made no scene changes",
          );
        return read;
      };

      // Reserve the last run for a whole answer. A fallback spends an ordinary
      // run and happens only once, including when a CLI cannot parse the patch.
      if (!revision || fellBack || calls >= STORYBOARD_RUNS - 1)
        return once(
          "Return the whole storyboard in script order, with no scene ids.",
        );
      try {
        return await once(storyboardRevisionPrompt(revision), revision);
      } catch (error) {
        ctx.signal.throwIfAborted();
        const why =
          error instanceof UnusableStoryboardRevision
            ? error.message
            : error instanceof JobFailure && error.reason === "invalid_output"
              ? "the answer did not match the scene revision format"
              : undefined;
        if (!why) throw error;
        fellBack = true;
        return once(
          `The scene revision could not be applied: ${why}. Return the whole storyboard in script order, with no scene ids. Keep every other scene as it was.`,
        );
      }
    };

    let base = ownerRevision(input);
    const started = Date.now();
    const tell = (used: StoryboardWay, unusable?: string) =>
      say?.({
        way: used,
        seconds: Math.round((Date.now() - started) / 1000),
        ...(unusable && { unusable }),
      });
    /** Undefined: the whole plan is asked for, as if there were no parts. */
    const inParts = async (): Promise<ReadStoryboard | undefined> => {
      try {
        const joined = await planInParts(runners, input, ctx, {
          prompt,
          catalogue,
          pictures,
          timeoutMs: STORYBOARD_TIMEOUT_MS,
        });
        // Together they are the first of the runs.
        calls = 1;
        tell("parts");
        return joined;
      } catch (error) {
        ctx.signal.throwIfAborted();
        if (error instanceof JobFailure && error.reason === "usage_limit")
          throw error;
        tell("parts", (error as Error).message);
        return undefined;
      }
    };
    // A version made again, for a comment or after a failure, answers for the whole.
    const fresh =
      input.comment === null && !input.drawn && job.lastFailure === undefined;
    let read = way === "parts" && fresh ? await inParts() : undefined;
    if (!read) {
      read = await ask(prompt, [], ctx, base);
      tell("whole");
    }
    let usable = read.broken.length === 0 ? read : undefined;
    let looked = false;
    while (calls < STORYBOARD_RUNS) {
      const problems = [...read.broken, ...read.weak].map((i) => i.message);
      const look =
        !looked && tools && read.affected.length === 0 && drawable(read);
      if (!look && read.broken.length === 0)
        if (problems.length === 0 || calls >= PATIENCE) break;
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
      if (read.affected.length === 0)
        base = {
          previous: read.output,
          untouched: read.untouched,
          required: [],
        };
      try {
        read = await ask(
          storyboardCorrection(prompt, {
            previous: base!.previous,
            problems,
            remarks: read.remarks.map((i) => i.message),
            sheets,
          }),
          sheets,
          correcting(ctx, correctionEffort),
          base,
          "correction",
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
    const apart = tools !== undefined && input.drawsApart === true;
    const plan = await withDrawings(
      runners,
      input,
      output.plan,
      ctx,
      tools,
      untouched,
      apart,
    );
    const toDraw = apart ? undrawn(plan) : [];
    return {
      output: { ...output, plan, ...(toDraw.length > 0 && { toDraw }) },
      assetIds: [],
    };
  };
}
