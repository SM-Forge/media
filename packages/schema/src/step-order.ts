import {
  ALL_STEP_KINDS,
  STEP_KINDS,
  type StepKind,
  type StepStatus,
} from "./common.js";
import { THUMBNAIL_STEP } from "./thumbnail-switch.js";

/**
 * FR-PL-1: the steps that must be approved before each one starts. The
 * storyboard and the voice both follow the script, side by side.
 */
export const STEP_NEEDS: Readonly<Record<StepKind, readonly StepKind[]>> = {
  topic: [],
  research: ["topic"],
  script: ["research"],
  storyboard: ["script"],
  voice: ["script"],
  preview: ["storyboard", "voice"],
  // Beside the preview; only the pack waits for it (V12-99).
  thumbnail: ["storyboard"],
  final: ["preview"],
  publish_pack: THUMBNAIL_STEP ? ["thumbnail", "final"] : ["final"],
};

const PAIRS: readonly (readonly [StepKind, StepKind])[] = [
  ["storyboard", "voice"],
  ...(THUMBNAIL_STEP ? [["preview", "thumbnail"] as const] : []),
];
/**
 * The other one of two steps that are made, and can wait for the owner, side by
 * side: the storyboard and the voice, the preview and the thumbnail.
 */
export const besideOf = (kind: StepKind): StepKind | undefined => {
  const pair = PAIRS.find((p) => p.includes(kind));
  return pair?.find((k) => k !== kind);
};

const follows = (kind: StepKind, earlier: StepKind): boolean =>
  STEP_NEEDS[kind].some((k) => k === earlier || follows(k, earlier));

/** Every step that `kind` needs, directly or through another one. */
export const stepsBefore = (kind: StepKind): StepKind[] =>
  STEP_KINDS.filter((k) => follows(kind, k));

/** Every step that needs `kind`, directly or through another one: what a new version of it may change (FR-PL-6). Also one that is off, so it is not taken for fresh later. */
export const stepsAfter = (kind: StepKind): StepKind[] =>
  ALL_STEP_KINDS.filter((k) => follows(k, kind));

interface AnyStep {
  kind: StepKind;
  version: number;
  status: StepStatus;
}

/** The latest version of each step of the pipeline, in its order. `steps` holds every version, in any order. */
export function latestSteps<T extends AnyStep>(steps: readonly T[]): T[] {
  const latest = new Map<StepKind, T>();
  for (const s of steps) {
    const seen = latest.get(s.kind);
    if (!seen || s.version > seen.version) latest.set(s.kind, s);
  }
  return STEP_KINDS.flatMap((kind) => latest.get(kind) ?? []);
}

/**
 * The one step a page shows a video at. Two can be open at once, the
 * storyboard and the voice: the one that waits for the owner goes first, then one
 * that failed or was stopped, or they would stay hidden behind a job. Then the first, in pipeline order, that
 * is not approved, or the last one when they all are.
 */
export function currentStep<T extends AnyStep>(
  steps: readonly T[],
): T | undefined {
  const latest = latestSteps(steps);
  const approved = new Set(
    latest.filter((s) => s.status === "approved").map((s) => s.kind),
  );
  const left = latest.filter((s) => s.status !== "approved");
  // Behind a step that is made again, what waits may go stale.
  const open = left.filter((s) =>
    stepsBefore(s.kind).every((k) => approved.has(k)),
  );
  return (
    open.find((s) => s.status === "waiting_owner") ??
    open.find((s) => s.status === "failed") ??
    left[0] ??
    latest.at(-1)
  );
}
