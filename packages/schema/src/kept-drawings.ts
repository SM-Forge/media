import { cueWord } from "./cues.js";
import type { DrawingRequest } from "./drawing.js";
import {
  wordsDuring,
  type StoryboardInput,
  type StoryboardPlan,
} from "./plan.js";

// V12-52 (FR-SB-6): a drawing is the most expensive part of a storyboard. One
// whose reasons did not change is kept when its storyboard is made again.

/**
 * Everything a drawing is made from: what its agent reads, and what the
 * pictures it checks show. The Studio writes it down with an earlier drawing,
 * the worker compares it with what the new plan asks for. Anything else, as
 * the scene's id or place in the plan, does not change the drawing; the scene
 * planned instead is not part of it either. Never `undefined`: it goes
 * through JSON.
 */
export function drawnFrom(
  input: Pick<StoryboardInput, "script" | "facts" | "brandKit">,
  plan: StoryboardPlan,
  scene: number,
) {
  const { scene: format, props, durationMs, side } = plan.scenes[scene]!;
  return {
    /** With its version. */
    format,
    brief: (props as DrawingRequest).brief,
    words: wordsDuring(plan, input.script, scene),
    durationMs,
    look: plan.look ?? null,
    side: side ?? null,
    sober: plan.sober ?? false,
    language: plan.language,
    captions: plan.captions.style,
    script: input.script.sections.map((s) => s.text),
    facts: input.facts,
    brandKit: input.brandKit ?? null,
  };
}
export type DrawnFrom = ReturnType<typeof drawnFrom>;

const pairs = (words: readonly string[]): string[] =>
  words.slice(1).map((w, i) => `${cueWord(words[i]!)} ${cueWord(w)}`);

/** Whether what was heard around a comment has two words in a row of these. */
export function heardIn(
  heard: readonly string[],
  spoken: readonly string[],
): boolean {
  const said = new Set(pairs(spoken));
  return pairs(heard).some((p) => said.has(p));
}
