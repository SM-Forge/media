import { z } from "zod";
import { Drawing, DrawingRequest, isDrawing, MAX_DRAWINGS } from "./drawing.js";
import {
  StoryboardInput,
  StoryboardOutput,
  StoryboardPlan,
  type PlannedScene,
} from "./plan.js";

// V12-62 (FR-SB-6, TRD §7): the storyboard job saves its plan, and each
// drawing the plan asks for is a job of its own.

/** A plan whose drawings are still to be made; `toDraw` names their scenes. */
export const StoryboardDraft = StoryboardOutput.extend({
  toDraw: z.array(z.string().min(1)).min(1).max(MAX_DRAWINGS),
});
export type StoryboardDraft = z.infer<typeof StoryboardDraft>;

/** What a drawing job gets: the plan, the scene to draw, and what `drawnFrom` reads. */
export const DrawingInput = StoryboardInput.pick({
  script: true,
  facts: true,
  brandKit: true,
  agentOrder: true,
}).extend({ plan: StoryboardPlan, sceneId: z.string().min(1) });
export type DrawingInput = z.infer<typeof DrawingInput>;

/** A drawing, or why there is none: its place then goes to the scene planned instead. */
export const DrawingOutput = z.union([
  z.strictObject({ drawing: Drawing }),
  z.strictObject({ failed: z.string().max(400) }),
]);
export type DrawingOutput = z.infer<typeof DrawingOutput>;

/** The scenes that ask for a drawing and have none yet. */
export const undrawn = (plan: Pick<StoryboardPlan, "scenes">): string[] =>
  plan.scenes.flatMap((s) =>
    isDrawing(s.scene) && !(s.props as { drawing?: unknown }).drawing
      ? [s.id]
      : [],
  );

/** The scene with its drawing; without one, the scene planned instead takes its place. */
export function drawnScene(
  scene: PlannedScene,
  drawing: Drawing | undefined,
): PlannedScene {
  const { brief, instead } = scene.props as DrawingRequest;
  if (drawing) return { ...scene, props: { brief, instead: null, drawing } };
  return instead
    ? { ...scene, scene: instead.scene, props: instead.props }
    : scene;
}
