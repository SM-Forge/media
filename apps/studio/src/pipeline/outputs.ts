import {
  ScriptInput,
  scriptOutputFor,
  STEP_OUTPUTS,
  type StepKind,
} from "@media/schema";

/**
 * The schema a job's result must meet: the step's output schema, plus the
 * rules that depend on the step's input (the script rules of FR-SC-1…3 and
 * FR-RS-1). The worker checks the same rules; the Studio checks them again
 * because it is the one that stores the result.
 */
export function jobOutputSchema(
  kind: StepKind,
  input: unknown,
): (typeof STEP_OUTPUTS)[StepKind] | ReturnType<typeof scriptOutputFor> {
  if (kind === "script") {
    const parsed = ScriptInput.safeParse(input);
    if (parsed.success) return scriptOutputFor(parsed.data);
  }
  return STEP_OUTPUTS[kind];
}
