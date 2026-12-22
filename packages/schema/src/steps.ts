import { z } from "zod";
import { Id, Mode, Platform, StepKind, StepStatus } from "./common.js";
import { CaptionWord, Storyboard } from "./storyboard.js";

/** PRD FR-TP-1: free text, a URL, or an app reference (repo path or URL, read-only). */
export const TopicInput = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text"), text: z.string().min(3).max(500) }),
  z.strictObject({ type: z.literal("url"), url: z.url() }),
  z.strictObject({ type: z.literal("app"), repo: z.string().min(1) }),
]);
export type TopicInput = z.infer<typeof TopicInput>;

export const TopicOutput = z.strictObject({
  title: z.string().min(1).max(120),
  topic: TopicInput,
});

/** PRD FR-RS-1: key facts with sources, an angle, and the claims to avoid. */
export const ResearchBrief = z.strictObject({
  topic: z.string().min(1),
  angle: z.string().min(1),
  facts: z
    .array(z.strictObject({ claim: z.string().min(1), source: z.url() }))
    .min(1),
  avoid: z.array(z.string().min(1)),
});
export type ResearchBrief = z.infer<typeof ResearchBrief>;

export const SECTION_KINDS = [
  "hook",
  "context",
  "point",
  "outcome",
  "cta",
] as const;

/** PRD FR-SC-1: 2–3 hooks, one chosen with its rationale (FR-PL-8). */
export const ScriptOutput = z
  .strictObject({
    hooks: z
      .array(
        z.strictObject({
          text: z.string().min(1).max(160),
          why: z.string().min(1),
        }),
      )
      .min(2)
      .max(3),
    chosenHook: z.number().int().min(0),
    rationale: z.string().min(1),
    sections: z
      .array(
        z.strictObject({
          kind: z.enum(SECTION_KINDS),
          text: z.string().min(1),
        }),
      )
      .min(1),
  })
  .refine((s) => s.chosenHook < s.hooks.length, {
    message: "chosenHook must point to one of the hooks",
    path: ["chosenHook"],
  });
export type ScriptOutput = z.infer<typeof ScriptOutput>;

export const StoryboardOutput = z.strictObject({
  rationale: z.string().min(1),
  storyboard: Storyboard,
});

/** PRD FR-VO-5: word-level timestamps for captions. */
export const VoiceOutput = z.strictObject({
  audioAssetId: Id,
  durationMs: z.number().int().positive(),
  words: z.array(CaptionWord).min(1),
});

export const FinalOutput = z.strictObject({
  videoAssetId: Id,
  durationMs: z.number().int().positive(),
  integratedLufs: z.number(),
  truePeakDb: z.number(),
});

/** PRD FR-PP-1: the zip holds the cover, the texts, the hashtags and the CTA; never the MP4. */
export const PublishPackOutput = z.strictObject({
  zipAssetId: Id,
  coverAssetId: Id,
  posts: z.partialRecord(Platform, z.string().min(1)),
  hashtags: z.array(z.string().regex(/^#[\p{L}\p{N}_]+$/u)).max(30),
  ctaKeyword: z.string().min(1),
});

/** `preview` is a gate with no job (TRD §6): its output is the approved storyboard plus the voice. */
export const PreviewOutput = z.strictObject({
  storyboardStepVersion: z.number().int().min(1),
  voiceStepVersion: z.number().int().min(1),
});

export const STEP_OUTPUTS = {
  topic: TopicOutput,
  research: ResearchBrief,
  script: ScriptOutput,
  storyboard: StoryboardOutput,
  voice: VoiceOutput,
  preview: PreviewOutput,
  final: FinalOutput,
  publish_pack: PublishPackOutput,
} as const satisfies Record<StepKind, z.ZodType>;

export const Step = z.strictObject({
  id: Id,
  videoId: Id,
  kind: StepKind,
  version: z.number().int().min(1),
  status: StepStatus,
  modeOverride: Mode.nullable(),
  input: z.unknown(),
  output: z.unknown().nullable(),
  comment: z.string().nullable(),
  rationale: z.string().nullable(),
  stale: z.boolean(),
});
export type Step = z.infer<typeof Step>;

/** PRD FR-PL-3 gate actions. A regeneration needs a comment, passed to the agent. */
export const GateAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("approve") }),
  z.strictObject({ action: z.literal("edit"), output: z.unknown() }),
  z.strictObject({
    action: z.literal("regenerate"),
    comment: z.string().trim().min(1, "a regeneration needs a comment"),
  }),
  z.strictObject({
    action: z.literal("reject"),
    reason: z.string().nullable(),
  }),
]);
export type GateAction = z.infer<typeof GateAction>;
