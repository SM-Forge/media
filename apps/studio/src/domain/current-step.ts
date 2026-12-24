import { STEP_KINDS, type StepKind, type StepStatus } from "@media/schema";

/**
 * The step a video is at: the first, in pipeline order, whose latest version
 * is not approved, or the last one when they all are. `steps` holds every
 * version, in any order.
 */
export function currentStep<
  T extends { kind: StepKind; version: number; status: StepStatus },
>(steps: readonly T[]): T | undefined {
  const latest = new Map<StepKind, T>();
  for (const s of steps) {
    const seen = latest.get(s.kind);
    if (!seen || s.version > seen.version) latest.set(s.kind, s);
  }
  const ordered = STEP_KINDS.flatMap((kind) => latest.get(kind) ?? []);
  return ordered.find((s) => s.status !== "approved") ?? ordered.at(-1);
}
