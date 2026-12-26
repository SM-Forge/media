import { z } from "zod";
import { AgentId, Id } from "./common.js";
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
 * V12-55: the last preview of the video that has sounds, and what it was
 * composed of. The worker keeps the sounds of what did not change.
 */
export const PreviewBefore = z.object({
  plan: StoryboardPlan,
  script: ScriptOutput,
  voice: VoiceOutput,
  /** With the owner's choices. */
  sounds: z.array(PlacedSound).max(60),
  /** Where the owner left a comment that preview did not read, on its timing. */
  commented: z.array(z.number().int().min(0)).default([]),
  /** Files that are deleted, or soon will be. */
  gone: z.array(Id).default([]),
});
export type PreviewBefore = z.infer<typeof PreviewBefore>;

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
  /** Absent when everything is placed anew. */
  before: PreviewBefore.optional(),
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
