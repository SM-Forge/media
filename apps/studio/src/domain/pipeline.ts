import { STEP_KINDS, type StepKind } from "@media/schema";

/** Steps that are a gate with no worker job (TRD §6): `preview` renders in the browser. */
export const GATE_ONLY_STEPS: ReadonlySet<StepKind> = new Set([
  "topic",
  "preview",
]);

export function hasJob(kind: StepKind): boolean {
  return !GATE_ONLY_STEPS.has(kind);
}

/** The step after `kind` in the fixed order (FR-PL-1), or null after publish_pack. */
export function nextStep(kind: StepKind): StepKind | null {
  return STEP_KINDS[STEP_KINDS.indexOf(kind) + 1] ?? null;
}

/** Every step after `kind`: the ones FR-PL-6 marks stale when `kind` gets a new approved version. */
export function downstreamOf(kind: StepKind): StepKind[] {
  return STEP_KINDS.slice(STEP_KINDS.indexOf(kind) + 1);
}
