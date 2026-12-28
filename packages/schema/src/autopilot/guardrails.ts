// What holds in every mode (#395). These are names and constants, never stored
// and never sent: a request that carries one is refused as an unknown setting.

export const AUTOPILOT_GUARDRAILS = [
  /** One Stop for searching, making and posting. */
  "one_stop",
  /** Its number is the owner's (1 to 3); that there is one is not. */
  "daily_maximum",
  "pause_after_failures",
  "no_broken_film",
  "never_twice",
  /** A sensitive topic never goes out without the owner's yes. */
  "sensitive_needs_yes",
  /** If sources contradict on the main point, the owner decides. */
  "numbers_need_a_source",
  "never_buys",
  /** No new video without a connected account, unless the owner posts by hand. */
  "needs_an_account",
] as const;
export type AutopilotGuardrail = (typeof AUTOPILOT_GUARDRAILS)[number];

/** After so many failed videos in a row a channel pauses itself. */
export const FAILURES_BEFORE_PAUSE = 3;
/** A video with a fault is repaired so often, and never more. */
export const REPAIRS_PER_VIDEO = 1;
