import type { z } from "zod";
import type { StepKind } from "./common.js";
import { StoryboardOutput } from "./plan.js";
import { FinalOutput } from "./final.js";
import { PreviewOutput } from "./preview.js";
import { ResearchBrief, ScriptOutput, TopicOutput } from "./steps.js";
import { PublishPackOutput } from "./publish.js";
import { ThumbnailOutput } from "./thumbnail.js";
import { VoiceOutput } from "./voice.js";

/** The output schema of each step, without the checks that depend on its input. */
export const STEP_OUTPUTS = {
  topic: TopicOutput,
  research: ResearchBrief,
  script: ScriptOutput,
  storyboard: StoryboardOutput,
  voice: VoiceOutput,
  preview: PreviewOutput,
  thumbnail: ThumbnailOutput,
  final: FinalOutput,
  publish_pack: PublishPackOutput,
} as const satisfies Record<StepKind, z.ZodType>;
