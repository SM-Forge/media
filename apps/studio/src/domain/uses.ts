import { isDeepStrictEqual } from "node:util";
import type { StepKind } from "@media/schema";

/**
 * FR-PL-6: the parts of a step's input that come from the steps before it.
 * Everything else in an input (the channel's settings, version numbers,
 * comments, the memory of other videos) is left out on purpose: none of it
 * starts a redo. A new field of an input belongs here when it comes from
 * another step; a test asks for that choice.
 */
export const STEP_USES: Readonly<Record<StepKind, readonly string[]>> = {
  topic: [],
  research: ["title", "topic"],
  script: ["title", "brief"],
  storyboard: ["script", "visuals", "facts", "sources"],
  voice: ["text", "beats", "lines"],
  preview: ["title", "plan", "script", "voice", "visuals"],
  final: ["plan", "script", "voice", "visuals", "sounds"],
  publish_pack: ["title", "script", "credits"],
};

/** As the database gives it back: no `undefined`, no order of keys. */
const saved = (value: unknown): unknown =>
  value === undefined ? undefined : JSON.parse(JSON.stringify(value));

/**
 * Whether a step would be made from the same things now as when it was made.
 * An input in another format is not the same: when in doubt, it is made again.
 */
export function usesTheSame(
  kind: StepKind,
  made: unknown,
  now: unknown,
): boolean {
  if (!isRecord(made) || !isRecord(now)) return false;
  return STEP_USES[kind].every((part) =>
    isDeepStrictEqual(saved(made[part]), saved(now[part])),
  );
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
