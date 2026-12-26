import {
  latestSteps,
  STEP_KINDS,
  stepsBefore,
  type StepKind,
  type StepStatus,
} from "@media/schema";

// The table of what each step needs is in the schema package: the pages show
// it too, and they cannot import the domain.
export {
  currentStep,
  GATE_ONLY_STEPS,
  hasJob,
  isEditable,
  latestSteps,
  STEP_NEEDS,
  stepsAfter,
  stepsBefore,
} from "@media/schema";

/**
 * FR-PL-1: whether a video can move: a step that never started, or is stale,
 * has all it needs approved; or every step is approved, so the video is done.
 */
export function canMove(
  steps: readonly { kind: StepKind; version: number; status: StepStatus }[],
): boolean {
  const at = new Map(latestSteps(steps).map((s) => [s.kind, s.status]));
  const approved = (kind: StepKind) => at.get(kind) === "approved";
  return (
    STEP_KINDS.every(approved) ||
    STEP_KINDS.some(
      (kind) =>
        [undefined, "stale"].includes(at.get(kind)) &&
        stepsBefore(kind).every(approved),
    )
  );
}
