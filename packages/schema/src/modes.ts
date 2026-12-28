import type { Mode } from "./common.js";

export interface ModeInputs {
  /** The video's own mode for this step. */
  stepOverride: Mode | null | undefined;
  /** The channel's default for this step kind. */
  channelDefault: Mode | null | undefined;
}

/** PRD FR-PL-4: `step override ?? channel default ?? manual`. */
export const effectiveMode = ({
  stepOverride,
  channelDefault,
}: ModeInputs): Mode => stepOverride ?? channelDefault ?? "manual";
