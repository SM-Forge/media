import { z } from "zod";
import {
  AgentId,
  Id,
  Language,
  Mode,
  Platform,
  StepKind,
  StepStatus,
} from "./common.js";
import { CaptionWord, Storyboard } from "./storyboard.js";

/** PRD FR-TP-1: free text, a URL, or an app reference (an absolute repo path, or a repo URL; read-only). */
export const TopicInput = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text"), text: z.string().min(3).max(500) }),
  z.strictObject({
    type: z.literal("url"),
    url: z.url({ protocol: /^https?$/ }),
  }),
  z.strictObject({
    type: z.literal("app"),
    repo: z
      .string()
      .max(500)
      .regex(
        /^(\/\S.*|https:\/\/\S+)$/,
        "an absolute repo path or an https:// repo URL",
      ),
  }),
]);
export type TopicInput = z.infer<typeof TopicInput>;

export const TopicOutput = z.strictObject({
  title: z.string().min(1).max(120),
  topic: TopicInput,
});

/** What the research job gets (TRD §7): the topic, the channel's language and agent order, and an owner comment on regeneration. */
export const ResearchInput = z.strictObject({
  title: z.string().min(1).max(120),
  topic: TopicInput,
  language: Language,
  agentOrder: z.array(AgentId).min(1),
  comment: z.string().min(1).nullable(),
});
export type ResearchInput = z.infer<typeof ResearchInput>;

/** A fact's source: a public http(s) URL, or `repo:<path>` for a file of the app repo (FR-TP-3). */
export const FactSource = z.union([
  z.url({ protocol: /^https?$/ }),
  z
    .string()
    .regex(/^repo:[^\s/][^\s]*$/, "expected repo:<path inside the repo>"),
]);

/** PRD FR-TP-3: what an app promo is about, read from the app repo. */
export const AppProfile = z.strictObject({
  features: z.array(z.string().min(1)).min(1),
  benefits: z.array(z.string().min(1)).min(1),
  targetUser: z.string().min(1),
  keyScreens: z.array(z.string().min(1)),
});
export type AppProfile = z.infer<typeof AppProfile>;

const briefShape = {
  topic: z.string().min(1),
  angle: z.string().min(1),
  facts: z
    .array(z.strictObject({ claim: z.string().min(1), source: FactSource }))
    .min(1),
  avoid: z.array(z.string().min(1)),
};

/**
 * The numbers in a text, as digit strings with their separators removed, so
 * "1,250", "1.250" and "1250" match each other. Used to trace every number
 * back to a sourced fact (PRD FR-RS-1).
 */
export function numbersIn(text: string): string[] {
  return [...text.matchAll(/\d(?:[\d.,]*\d)?/g)].map((m) =>
    m[0].replace(/[.,]/g, ""),
  );
}

/**
 * PRD FR-RS-1: every number the brief states outside its facts (the angle,
 * the app profile) must appear in a fact, and every fact has a source. The
 * claims to avoid are exempt: they are what the video must not say.
 */
export function unsourcedNumbers(brief: {
  angle: string;
  facts: readonly { claim: string }[];
  app?: AppProfile | undefined;
}): { path: (string | number)[]; number: string }[] {
  const sourced = new Set(brief.facts.flatMap((f) => numbersIn(f.claim)));
  const texts: { path: (string | number)[]; text: string }[] = [
    { path: ["angle"], text: brief.angle },
  ];
  if (brief.app) {
    const { features, benefits, targetUser, keyScreens } = brief.app;
    for (const [key, list] of [
      ["features", features],
      ["benefits", benefits],
      ["keyScreens", keyScreens],
    ] as const)
      list.forEach((text, i) => texts.push({ path: ["app", key, i], text }));
    texts.push({ path: ["app", "targetUser"], text: targetUser });
  }
  return texts.flatMap(({ path, text }) =>
    numbersIn(text)
      .filter((n) => !sourced.has(n))
      .map((number) => ({ path, number })),
  );
}

function checkNumbers(
  brief: Parameters<typeof unsourcedNumbers>[0],
  ctx: z.core.$RefinementCtx,
): void {
  for (const { path, number } of unsourcedNumbers(brief))
    ctx.addIssue({
      code: "custom",
      path,
      message: `the number ${number} is not in any sourced fact`,
    });
}

/** PRD FR-RS-1: key facts with sources, an angle, and the claims to avoid; an app promo adds its app profile. */
export const ResearchBrief = z
  .strictObject({ ...briefShape, app: AppProfile.optional() })
  .superRefine(checkNumbers);
export type ResearchBrief = z.infer<typeof ResearchBrief>;

/** The brief asked of an agent for a text or URL topic: no app profile. */
export const TopicResearchBrief = z
  .strictObject(briefShape)
  .superRefine(checkNumbers);

/** The brief asked of an agent for an app promo: the app profile is required (FR-TP-3). */
export const AppResearchBrief = z
  .strictObject({ ...briefShape, app: AppProfile })
  .superRefine(checkNumbers);

/** The output schema of a research run: both are valid `ResearchBrief`s. */
export function researchBriefFor(
  topic: TopicInput,
): typeof TopicResearchBrief | typeof AppResearchBrief {
  return topic.type === "app" ? AppResearchBrief : TopicResearchBrief;
}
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
