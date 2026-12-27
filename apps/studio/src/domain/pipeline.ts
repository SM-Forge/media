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
 * V12-99: the steps a video goes through. One that was past its final before
 * there was a thumbnail step keeps the title card of its pack, until a new
 * storyboard is approved. `steps` holds every version.
 */
export function stepsOf(
  steps: readonly {
    kind: StepKind;
    status: StepStatus;
    keepable: boolean;
    createdAt: Date;
  }[],
): readonly StepKind[] {
  const boards = steps.filter((s) => s.kind === "storyboard");
  const planned = Math.max(...boards.map((s) => s.createdAt.getTime()));
  const past =
    !steps.some((s) => s.kind === "thumbnail") &&
    steps.some(
      (s) =>
        s.kind === "final" &&
        (s.status === "approved" || s.keepable) &&
        s.createdAt.getTime() > planned,
    );
  return past ? STEP_KINDS.filter((k) => k !== "thumbnail") : STEP_KINDS;
}

/**
 * FR-PL-1: whether a video can move: a step that never started, or is stale,
 * has all it needs approved; or every step is approved, so the video is done.
 */
export function canMove(
  steps: readonly { kind: StepKind; version: number; status: StepStatus }[],
  /** Those it goes through (`stepsOf`). */
  kinds: readonly StepKind[] = STEP_KINDS,
): boolean {
  const at = new Map(latestSteps(steps).map((s) => [s.kind, s.status]));
  const approved = (kind: StepKind) => at.get(kind) === "approved";
  return (
    kinds.every(approved) ||
    kinds.some(
      (kind) =>
        [undefined, "stale"].includes(at.get(kind)) &&
        stepsBefore(kind).every((k) => !kinds.includes(k) || approved(k)),
    )
  );
}
