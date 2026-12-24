import { STEP_KINDS, type StepKind, type StepStatus } from "@media/schema";

interface AnyStep {
  kind: StepKind;
  version: number;
  status: StepStatus;
}

/** The latest version of each step, in pipeline order. `steps` holds every version, in any order. */
export function latestSteps<T extends AnyStep>(steps: readonly T[]): T[] {
  const latest = new Map<StepKind, T>();
  for (const s of steps) {
    const seen = latest.get(s.kind);
    if (!seen || s.version > seen.version) latest.set(s.kind, s);
  }
  return STEP_KINDS.flatMap((kind) => latest.get(kind) ?? []);
}

/**
 * The step a video is at: the first, in pipeline order, whose latest version
 * is not approved, or the last one when they all are.
 */
export function currentStep<T extends AnyStep>(
  steps: readonly T[],
): T | undefined {
  const latest = latestSteps(steps);
  return latest.find((s) => s.status !== "approved") ?? latest.at(-1);
}
