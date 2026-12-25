import { z } from "zod";
import { AgentId } from "./common.js";
import { StoryboardPlan } from "./plan.js";
import { NoSounds, PlacedSound, SoundId } from "./sounds.js";
import { ScriptOutput } from "./steps.js";
import { Visual } from "./visuals.js";
import { VoiceOutput } from "./voice.js";

const versions = {
  storyboardStepVersion: z.number().int().min(1),
  voiceStepVersion: z.number().int().min(1),
};

/**
 * TRD §7 `preview` (V12-31): what the video is composed of, so that the
 * worker can place its sound effects on the real timing.
 */
export const PreviewInput = z.strictObject({
  ...versions,
  title: z.string().min(1).max(120),
  plan: StoryboardPlan,
  script: ScriptOutput,
  voice: VoiceOutput,
  /** What the pictures show, for the agent. */
  visuals: z.array(Visual).default([]),
  styleMd: z.string(),
  agentOrder: z.array(AgentId).min(1),
  comment: z.string().min(1).nullable(),
  /** Read when the job starts (FR-SD-4): never to be heard again. */
  banned: z.array(SoundId).default([]),
  /** Heard in the channel's last videos: others first. */
  recent: z.array(SoundId).default([]),
  /** Approved by the owner in earlier videos, and what they were heard as. */
  kept: z
    .array(z.strictObject({ sound: SoundId, heardAs: z.string() }))
    .default([]),
});
export type PreviewInput = z.infer<typeof PreviewInput>;

/**
 * The versions the preview composes (ADR-M10), and its sound effects. A
 * preview from before V12-31 has none.
 */
export const PreviewOutput = z.strictObject({
  ...versions,
  sounds: z.array(PlacedSound).max(60).optional(),
  noSounds: NoSounds.optional(),
});
export type PreviewOutput = z.infer<typeof PreviewOutput>;
