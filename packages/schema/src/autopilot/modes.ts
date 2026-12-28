import { z } from "zod";
import { PostingSettings } from "../posting.js";

// The three modes of the Autopilot (#395). A mode only presets the settings
// below; the owner can change each one.

export const AutopilotMode = z.enum(["ask", "show", "full"]);
export type AutopilotMode = z.infer<typeof AutopilotMode>;

export const AUTOPILOT_MODE_LABELS: Record<AutopilotMode, string> = {
  ask: "Ask me",
  show: "Show me first",
  full: "Full auto",
};

/** What a mode presets, and nothing else. */
export const AutopilotPreset = z.strictObject({
  /** Who picks the topic: the owner, from the best three, or the Studio. */
  topic: z.enum(["me", "studio"]),
  /** Whether this step waits for the owner. */
  script: z.boolean(),
  storyboard: z.boolean(),
  voice: z.boolean(),
  thumbnail: z.boolean(),
  /** As soon as there is a topic, the night before, or the morning of the day. */
  make: z.enum(["now", "night", "day"]),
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
