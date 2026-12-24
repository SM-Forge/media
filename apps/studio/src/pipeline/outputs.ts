import {
  ScriptInput,
  scriptOutputFor,
  STEP_OUTPUTS,
  StoryboardInput,
  storyboardOutputFor,
  type StepKind,
} from "@media/schema";

/**
 * The schema a job's result must meet: the step's output schema, plus the
 * rules that depend on the step's input (the script rules of FR-SC-1…3 and
 * FR-RS-1; the storyboard plan rules of FR-SB-1/2). The worker checks the
 * same rules; the Studio checks them again because it is the one that
 * stores the result. The scene catalogue checks of a plan run in the worker,
 * which has the scene library, and again when the plan is composed with the
 * voice (ADR-M10).
 */
export function jobOutputSchema(
  kind: StepKind,
  input: unknown,
):
  | (typeof STEP_OUTPUTS)[StepKind]
  | ReturnType<typeof scriptOutputFor>
  | ReturnType<typeof storyboardOutputFor> {
  if (kind === "script") {
    const parsed = ScriptInput.safeParse(input);
    if (parsed.success) return scriptOutputFor(parsed.data);
  }
  if (kind === "storyboard") {
    const parsed = StoryboardInput.safeParse(input);
    if (parsed.success) return storyboardOutputFor(parsed.data);
  }
  return STEP_OUTPUTS[kind];
}

/**
 * The assets an output names, at any depth (`audioAssetId`, the `assetId` of
 * each visual…). Each must be one the job uploaded and the Studio verified
 * (TRD §4.2).
 */
export function outputAssetIds(output: unknown): string[] {
  if (typeof output !== "object" || output === null) return [];
  return Object.entries(output).flatMap(([key, value]) =>
    typeof value === "string"
      ? /assetId$/i.test(key)
        ? [value]
        : []
      : outputAssetIds(value),
  );
}
