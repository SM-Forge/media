import {
  completeProps,
  resolveScene,
  type CatalogueEntry,
} from "@media/scenes";
import {
  joinOutline,
  readOutline,
  readStoryboard,
  storyboardGroupFor,
  StoryboardOutline,
  type ReadStoryboard,
  type StoryboardGroup,
  type StoryboardInput,
} from "@media/schema";
import { runAgent, type Runners } from "./agent.js";
import { inPhase, type JobContext } from "./handlers.js";
import { groupPrompt, outlinePrompt } from "./prompts/storyboard-parts.js";
import type { VisualPicture } from "./prompts/storyboard.js";

/** Agents at work at once for one storyboard. */
export const MAX_GROUPS = 3;
/** Under this many scenes, two groups are enough. */
const SCENES_FOR_THREE = 12;

/** Neighbouring scenes, by number, in groups of about the same size. */
export function groupsOf(scenes: number): { first: number; last: number }[] {
  const count = Math.min(scenes, scenes < SCENES_FOR_THREE ? 2 : MAX_GROUPS);
  const until = (i: number) => Math.round((i * scenes) / count);
  return Array.from({ length: count }, (_, i) => ({
    first: until(i) + 1,
    last: until(i + 1),
  }));
}

/**
 * The first plan in parts (V12-68): an outline, then its groups at the same
 * time. Throws when the outline or a group cannot be used; the first group
 * that fails ends the others, and none is still running when this returns.
 */
export async function planInParts(
  runners: Runners,
  input: StoryboardInput,
  ctx: JobContext,
  {
    prompt,
    catalogue,
    pictures,
    timeoutMs,
  }: {
    prompt: string;
    catalogue: readonly CatalogueEntry[];
    pictures: readonly VisualPicture[];
    timeoutMs: number;
  },
): Promise<ReadStoryboard> {
  const task = { kind: "storyboard", cwd: ctx.workdir, timeoutMs } as const;
  const { output: outline } = await runAgent(runners, input.agentOrder, ctx, {
    ...task,
    way: "outline",
    prompt: outlinePrompt(prompt),
    images: pictures.map((p) => p.file),
    outputSchema: StoryboardOutline,
  });
  const outlined = readOutline(outline, input, resolveScene);
  if (outlined.broken.length > 0)
    throw new Error(
      `the outline breaks a rule: ${outlined.broken.map((i) => i.message).join("; ")}`,
    );

  const stop = new AbortController();
  const stage: JobContext = {
    ...inPhase(ctx, "working"),
    signal: AbortSignal.any([ctx.signal, stop.signal]),
  };
  const write = async (group: {
    first: number;
    last: number;
  }): Promise<StoryboardGroup> => {
    const { first, last } = group;
    const shown = new Set(
      outline.scenes.slice(first - 1, last).flatMap((s) => s.pictures),
    );
    const seen = pictures.filter((p) => shown.has(p.name));
    const { output } = await runAgent(runners, input.agentOrder, stage, {
      ...task,
      way: "group",
      previousSceneCount: outline.scenes.length,
      prompt: groupPrompt(input, catalogue, seen, outline, outlined, group),
      images: seen.map((p) => p.file),
      outputSchema: storyboardGroupFor(input),
    });
    const numbers = new Set(output.scenes.map((s) => s.number));
    const asked = last - first + 1;
    if (
      output.scenes.length !== asked ||
      numbers.size !== asked ||
      [...numbers].some((n) => n < first || n > last)
    )
      throw new Error(
        `the group of scenes ${first} to ${last} returned ${output.scenes.map((s) => s.number).join(", ")}`,
      );
    return output;
  };
  const groups = await Promise.all(
    groupsOf(outline.scenes.length).map((group) =>
      write(group).catch((error: unknown) => {
        // Only the first one counts: the others fail because they were ended.
        stop.abort(error);
        return undefined;
      }),
    ),
  );
  ctx.signal.throwIfAborted();
  if (stop.signal.aborted) throw stop.signal.reason;
  return readStoryboard(
    joinOutline(
      outline,
      groups.filter((g) => g !== undefined),
    ),
    input,
    { resolve: resolveScene, complete: completeProps },
  );
}
