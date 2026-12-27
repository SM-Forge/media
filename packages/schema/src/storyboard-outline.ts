import { z } from "zod";
import { EXPRESSIONS, PRESENTER_POSES } from "./avatar.js";
import type { StoryboardInput } from "./plan.js";
import type { SceneBounds, SceneResolver } from "./storyboard.js";
import {
  answerDetails,
  posed,
  readStoryboard,
  scene,
  type ReadStoryboard,
  type StoryboardAnswer,
} from "./storyboard-answer.js";

// V12-68, a test: a storyboard in parts. An outline chooses the scenes, then
// groups of neighbours get their props at the same time. What the outline
// chose stays: a group cannot undo the variety of the whole.

const outlined = scene.omit({ props: true }).extend({
  pictures: z
    .array(z.string())
    .describe("the research's visuals it shows, by name: v3; empty for none"),
  words: z
    .string()
    .describe("the few words or the number on screen; empty for none"),
  part: z
    .string()
    .describe(
      "its part in the rhythm, in a few words: what it does for the viewer there, and what changes while it lasts",
    ),
});

export const StoryboardOutline = answerDetails.extend({
  rhythm: z
    .string()
    .describe(
      "in two sentences, how the video moves from its start to its end",
    ),
  scenes: z.array(outlined).min(1).max(40),
});
export type StoryboardOutline = z.infer<typeof StoryboardOutline>;

/** What a group writes: the props of its scenes, by their number in the outline. */
export type StoryboardGroup = {
  scenes: (Pick<z.infer<typeof posed>, "props"> &
    Partial<Pick<z.infer<typeof posed>, "presenter">> & { number: number })[];
};

/** Closed and required throughout, for both CLIs. */
export function storyboardGroupFor({
  presenter,
}: Pick<StoryboardInput, "presenter">): z.ZodType<StoryboardGroup> {
  const number = z
    .number()
    .int()
    .min(1)
    .describe("the scene's number in the outline");
  const { props, presenter: pose } = posed.shape;
  return z.strictObject({
    scenes: z
      .array(
        presenter
          ? z.strictObject({ number, props, presenter: pose })
          : z.strictObject({ number, props }),
      )
      .min(1)
      .max(40),
  });
}

/**
 * The outline held to every rule that can be told without the props: the
 * words the scenes start on, their time, their order, the sides, how often a
 * scene comes, the last videos, small pictures.
 */
export function readOutline(
  outline: StoryboardOutline,
  input: StoryboardInput,
  resolve: SceneResolver,
): ReadStoryboard {
  const { rationale, look, sober, missing } = outline;
  return readStoryboard(
    {
      rationale,
      look,
      sober,
      missing,
      scenes: outline.scenes.map(
        ({ section, from, scene, side, pictures }) => ({
          section,
          from,
          scene,
          side,
          props: JSON.stringify(pictures.map((visual) => ({ visual }))),
          // Each group poses the presenter in its own scenes.
          ...(input.presenter && {
            presenter: { pose: PRESENTER_POSES[0], expression: EXPRESSIONS[0] },
          }),
        }),
      ),
    },
    input,
    {
      resolve: (ref): SceneBounds | undefined => {
        const def = resolve(ref);
        return (
          def && {
            ...def,
            propsSchema: z.unknown(),
            untrue: () => undefined,
            unclear: () => undefined,
          }
        );
      },
      complete: (_, props) => props,
    },
  );
}

/** The scenes an outline and its groups make together: the answer one run would have given. */
export function joinOutline(
  { rationale, look, sober, missing, scenes }: StoryboardOutline,
  groups: readonly StoryboardGroup[],
): StoryboardAnswer {
  const written = new Map(
    groups.flatMap((g) => g.scenes).map((s) => [s.number, s]),
  );
  return {
    rationale,
    look,
    sober,
    missing,
    scenes: scenes.map(({ section, from, scene, side }, i) => {
      const { props, presenter } = written.get(i + 1)!;
      return {
        section,
        from,
        scene,
        side,
        props,
        ...(presenter && { presenter }),
      };
    }),
  };
}
