import { z } from "zod";
import type { Mode, StepKind } from "../common.js";
import { PostingHour, PostingSettings } from "../posting.js";

// The three modes of the Autopilot (#395). A mode only presets the settings
// below; the owner can change each one.

export const AutopilotMode = z.enum(["ask", "show", "full"]);
export type AutopilotMode = z.infer<typeof AutopilotMode>;

export const AUTOPILOT_MODE_LABELS: Record<AutopilotMode, string> = {
  ask: "Ask me",
  show: "Show me first",
  full: "Full auto",
};

export const GENERATION_DAYS_BEFORE = { min: 0, max: 6 } as const;

export const GenerationTime = z.union([
  z.enum(["now", "night", "day"]),
  z.strictObject({
    daysBefore: z
      .number()
      .int()
      .min(GENERATION_DAYS_BEFORE.min)
      .max(GENERATION_DAYS_BEFORE.max),
    time: PostingHour.shape.time,
  }),
]);
export type GenerationTime = z.infer<typeof GenerationTime>;

/** What a mode presets, and nothing else. */
export const AutopilotPreset = z.strictObject({
  /** Who picks the topic: the owner, from the best three, or the Studio. */
  topic: z.enum(["me", "studio"]),
  /** Whether this step waits for the owner. */
  script: z.boolean(),
  storyboard: z.boolean(),
  voice: z.boolean(),
  thumbnail: z.boolean(),
  /** Immediate, a preset local time, or a custom local time relative to posting. */
  make: GenerationTime,
  /** What a finished video waits for; the words of the posting settings (FR-PO-4). */
  before: PostingSettings.shape.before,
  /** A check finds a fault: ask, repair once and ask, or repair once and leave it out. */
  check: z.enum(["ask", "again", "leave"]),
  /** Ask, or leave it out. "Let it through" does not exist (`sensitive_needs_yes`). */
  sensitive: z.enum(["ask", "leave"]),
});
export type AutopilotPreset = z.infer<typeof AutopilotPreset>;
export type AutopilotPresetKey = keyof AutopilotPreset;
export const AUTOPILOT_PRESET_KEYS = AutopilotPreset.keyof().options;

export const AUTOPILOT_PRESETS: Readonly<
  Record<AutopilotMode, Readonly<AutopilotPreset>>
> = {
  ask: {
    topic: "me",
    script: true,
    storyboard: false,
    voice: false,
    thumbnail: false,
    make: "now",
    before: "yes",
    check: "ask",
    sensitive: "ask",
  },
  show: {
    topic: "studio",
    script: false,
    storyboard: false,
    voice: false,
    thumbnail: false,
    make: "night",
    before: "yes",
    check: "again",
    sensitive: "ask",
  },
  full: {
    topic: "studio",
    script: false,
    storyboard: false,
    voice: false,
    thumbnail: false,
    make: "night",
    before: "stop",
    check: "leave",
    sensitive: "leave",
  },
};

/**
 * Which steps of a video of the Autopilot wait at their gate. The final and the
 * publish pack never do: the one yes (`OneYes`) stands for both.
 */
export const autopilotModes = (
  s: Pick<AutopilotPreset, "script" | "storyboard" | "voice" | "thumbnail">,
): Partial<Record<StepKind, Mode>> => {
  const gate = (waits: boolean): Mode => (waits ? "manual" : "auto");
  return {
    topic: "auto",
    research: "auto",
    script: gate(s.script),
    storyboard: gate(s.storyboard),
    voice: gate(s.voice),
    preview: "auto",
    thumbnail: gate(s.thumbnail),
    ...ONE_YES_STEPS,
  };
};

/** What the one yes stands for, and so no gate of its own. */
export const ONE_YES_STEPS = { final: "auto", publish_pack: "auto" } as const;
