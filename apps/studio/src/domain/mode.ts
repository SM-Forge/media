import type { Mode } from "@media/schema";

export interface ModeInputs {
  /** Settings: global auto runs every step through publish_pack with no gate (FR-PL-5). */
  globalAuto: boolean;
  /** The step's own override, set from its gate. */
  stepOverride: Mode | null | undefined;
  /** The channel's default for this step kind. */
  channelDefault: Mode | null | undefined;
}

/** PRD FR-PL-4: `globalAuto ? auto : (step override ?? channel default ?? manual)`. */
export function effectiveMode({
  globalAuto,
  stepOverride,
  channelDefault,
}: ModeInputs): Mode {
  if (globalAuto) return "auto";
  return stepOverride ?? channelDefault ?? "manual";
}
