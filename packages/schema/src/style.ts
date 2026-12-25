import { z } from "zod";
import { AgentId, Id } from "./common.js";
import { StepFailure } from "./steps.js";

/** PRD FR-CH-3: what a generated STYLE.md holds. */
export const STYLE_LIMITS = {
  references: [3, 5],
  rules: [15, 25],
  neverDo: [3, 10],
  /** A reference is a short video: longer or bigger ones are refused. */
  referenceMs: 300_000,
  referenceBytes: 200_000_000,
} as const;

export const STYLE_AREAS = [
  "hook",
  "pacing",
  "captions",
  "visuals",
  "voice",
  "audio",
  "structure",
  "cta",
  "length",
] as const;

export const STYLE_AREA_LABELS: Record<(typeof STYLE_AREAS)[number], string> = {
  hook: "Hook",
  pacing: "Pacing",
  captions: "Captions",
  visuals: "Visuals",
  voice: "Voice",
  audio: "Audio",
  structure: "Order",
  cta: "CTA",
  length: "Length",
};

const Line = (min: number, max: number) => z.string().trim().min(min).max(max);

/** A rule a gate can check names a number (a duration, a count, a level). */
export const isMeasurable = (rule: string): boolean => /\d/.test(rule);

const RuleShape = z.strictObject({
  area: z.enum(STYLE_AREAS),
  rule: Line(10, 200),
  /** What the references showed: the measure the rule comes from. */
  evidence: Line(5, 300),
});

const GuideShape = {
  neverDo: z
    .array(Line(5, 200))
    .min(STYLE_LIMITS.neverDo[0])
    .max(STYLE_LIMITS.neverDo[1]),
  differences: z.array(Line(5, 300)).min(1).max(8),
  /**
   * Only when every reference follows the same order (FR-SC-2): every video
   * of the channel then keeps it, instead of the order of its story.
   */
  structure: z.array(Line(3, 160)).min(3).max(10).nullable(),
};

/** The agent's answer (FR-CH-3): a rule with no number is dropped from it, not refused. */
export const StyleAnswer = z.strictObject({
  rules: z
    .array(RuleShape)
    .min(STYLE_LIMITS.rules[0])
    .max(STYLE_LIMITS.rules[1]),
  ...GuideShape,
});
export type StyleAnswer = z.infer<typeof StyleAnswer>;

/** What STYLE.md is rendered from: 15–25 measurable rules. */
export const StyleGuide = z.strictObject({
  rules: z
    .array(
      RuleShape.refine((r) => isMeasurable(r.rule), {
        message: "a rule must be measurable: give it a number",
        path: ["rule"],
      }),
    )
    .min(STYLE_LIMITS.rules[0], {
      message: `STYLE.md needs ${STYLE_LIMITS.rules[0]}–${STYLE_LIMITS.rules[1]} measurable rules (each with a number)`,
    })
    .max(STYLE_LIMITS.rules[1]),
  ...GuideShape,
});
export type StyleGuide = z.infer<typeof StyleGuide>;

/** Always the first never-do item: the references inspire, they are never copied (FR-CH-3). */
export const NEVER_COPY =
  "Never copy a reference: no shot, line, joke, caption, layout or sound is reused, even reworded.";

/**
 * STYLE.md from the guide. Its only `Structure` heading is the override,
 * written when the guide has one, so the script step reads it (FR-SC-2).
 */
export function renderStyleMd(guide: StyleGuide, references: number): string {
  const lines = [
    "# STYLE.md",
    "",
    `Measured from ${references} reference videos (PRD FR-CH-3). Be inspired by them, never copy them: follow the measurable patterns below, never a shot, a line, a joke, a caption or a layout.`,
    "",
    "## Rules",
    "",
    ...guide.rules.map(
      (r, i) =>
        `${i + 1}. **${STYLE_AREA_LABELS[r.area]}:** ${r.rule} _(Measured: ${r.evidence})_`,
    ),
    "",
    "## Never do",
    "",
    `- ${NEVER_COPY}`,
    ...guide.neverDo.map((n) => `- ${n}`),
    "",
    "## How the references differ",
    "",
    ...guide.differences.map((d) => `- ${d}`),
  ];
  if (guide.structure)
    lines.push(
      "",
      "## Structure",
      "",
      ...guide.structure.map((s, i) => `${i + 1}. ${s}`),
    );
  return `${lines.join("\n")}\n`;
}

/** What the worker measured of one reference: numbers only, never what it says. */
export const ReferenceMeasures = z.strictObject({
  durationS: z.number().positive(),
  /** Hard cuts and softer visual changes together. */
  changesPerMinute: z.number().min(0),
  integratedLufs: z.number().nullable(),
  /** As whisper.cpp names it: `fr`. */
  language: z.string().max(40).nullable(),
  wordsPerMinute: z.number().int().min(0),
  firstWordS: z.number().min(0).nullable(),
});
export type ReferenceMeasures = z.infer<typeof ReferenceMeasures>;

const references = <T extends z.ZodType>(item: T) =>
  z.array(item).min(STYLE_LIMITS.references[0]).max(STYLE_LIMITS.references[1]);

/** What the `style` job gets (TRD §7). */
export const StyleJobInput = z.strictObject({
  referenceAssetIds: references(Id),
  agentOrder: z.array(AgentId).min(1),
});
export type StyleJobInput = z.infer<typeof StyleJobInput>;

export const StyleJobOutput = z.strictObject({
  guide: StyleGuide,
  /** In the order of `referenceAssetIds`. */
  measures: references(ReferenceMeasures),
});
export type StyleJobOutput = z.infer<typeof StyleJobOutput>;

/** A reference video of a channel (PRD FR-CH-5). */
export const Reference = z.strictObject({
  /** Its `reference` asset. */
  id: Id,
  /** The name of the uploaded file, for the owner only. */
  name: z.string(),
  bytes: z.number().int().positive(),
  measures: ReferenceMeasures.nullable(),
  expiresAt: z.iso.datetime(),
});
export type Reference = z.infer<typeof Reference>;

/** `POST /api/channels/:id/references`, once the asset is uploaded. */
export const ReferenceCreate = z.strictObject({
  assetId: Id,
  name: z.string().trim().min(1).max(120),
});
export type ReferenceCreate = z.infer<typeof ReferenceCreate>;

export const StyleRunStatus = z.enum([
  "queued",
  "running",
  "paused_usage_limit",
  "done",
  "failed",
]);
export type StyleRunStatus = z.infer<typeof StyleRunStatus>;

/** One STYLE.md written from the references. The channel uses it only once the owner says so. */
export const StyleRun = z.strictObject({
  id: Id,
  channelId: Id,
  status: StyleRunStatus,
  /** What it is made from; its evidence calls them `ref-1`, `ref-2`… in this order. */
  referenceIds: z.array(Id),
  guide: StyleGuide.nullable(),
  failure: StepFailure.nullable(),
  /** What the owner decided; null while a finished one waits for the review. */
  decision: z.enum(["used", "dismissed"]).nullable(),
  createdAt: z.iso.datetime(),
});
export type StyleRun = z.infer<typeof StyleRun>;

/** `GET /api/channels/:id/references`. */
export const ChannelReferences = z.strictObject({
  references: z.array(Reference),
  /** The latest one. */
  run: StyleRun.nullable(),
});
export type ChannelReferences = z.infer<typeof ChannelReferences>;

const STORY_RULE = new RegExp(
  String.raw`^\d+\. \*\*(${STYLE_AREA_LABELS.structure}|${STYLE_AREA_LABELS.cta}):\*\*`,
);

/**
 * STYLE.md as the script step reads it: without its measured rules on the
 * order of the parts and on the call to action, which would tell and end every
 * video the same way. Both are the story's (FR-SC-2, FR-SC-5), unless a
 * `Structure` section fixes the order on purpose.
 */
export function styleForStory(styleMd: string): string {
  return styleMd
    .split("\n")
    .filter((line) => !STORY_RULE.test(line))
    .join("\n");
}

const { visuals, pacing } = STYLE_AREA_LABELS;
const PICTURE_RULE = new RegExp(
  String.raw`^\d+\. \*\*(${visuals}|${pacing}):\*\*`,
);
const MEASURED = " _(Measured: ";

/**
 * STYLE.md as the storyboard step reads it (V12-28): of the measured rules,
 * the ones on pictures and pace, without their proof; and what the owner wrote
 * themselves. The voice, the captions and the order are decided elsewhere.
 */
export function styleForPictures(styleMd: string): string {
  const [text] = styleMd.split("\n## How the references differ");
  return text!
    .split("\n")
    .filter((line) => !/^\d+\. \*\*/.test(line) || PICTURE_RULE.test(line))
    .map((line) => line.split(MEASURED)[0]!)
    .join("\n")
    .trim();
}
