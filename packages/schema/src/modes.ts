import type { Mode } from "./common.js";

export interface ModeInputs {
  /** Settings: global auto runs every step through publish_pack with no gate (FR-PL-5). */
  globalAuto: boolean;
  /** The video's own mode for this step. */
  stepOverride: Mode | null | undefined;
  /** The channel's default for this step kind. */
  channelDefault: Mode | null | undefined;
  /** The final of a video that was set to start at an hour (FR-PL-12). */
  finalOfSetHour?: boolean;
}

/** FR-PL-12: the owner was promised this gate, so global auto does not pass it. */
export const keepsGate = ({ finalOfSetHour, stepOverride }: ModeInputs) =>
  finalOfSetHour === true && stepOverride === "manual";

/**
 * PRD FR-PL-4: `globalAuto ? auto : (step override ?? channel default ?? manual)`,
 * but for `keepsGate`.
 */
export function effectiveMode(inputs: ModeInputs): Mode {
  const { globalAuto, stepOverride, channelDefault } = inputs;
  if (globalAuto && !keepsGate(inputs)) return "auto";
  return stepOverride ?? channelDefault ?? "manual";
}
