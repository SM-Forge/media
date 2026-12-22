import { z } from "zod";

/** PRD FR-CH-3: what a generated STYLE.md holds. */
export const STYLE_LIMITS = {
  references: [3, 5],
  rules: [15, 25],
  neverDo: [3, 10],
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

const AREA_LABELS: Record<(typeof STYLE_AREAS)[number], string> = {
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
   * Only when every reference follows the same order and it is not the
   * default one (FR-SC-2): it then overrides the default structure.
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
        `${i + 1}. **${AREA_LABELS[r.area]}:** ${r.rule} _(Measured: ${r.evidence})_`,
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
