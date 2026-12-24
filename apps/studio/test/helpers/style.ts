import type { StyleGuide, StyleJobOutput } from "@media/schema";

/** A guide as the agent writes it (PRD FR-CH-3). */
export const styleGuide = (over: Partial<StyleGuide> = {}): StyleGuide => ({
  rules: Array.from({ length: 15 }, (_, i) => ({
    area: "pacing" as const,
    rule: `Change the scene every ${i + 1} s.`,
    evidence: `Median shot of ${i + 1} s in ref-1 and ref-2.`,
  })),
  neverDo: ["Open on a logo.", "Show a full sentence.", "Use stock photos."],
  differences: ["ref-2 cuts twice as often as ref-1."],
  structure: null,
  ...over,
});

export const styleOutput = (references = 3): StyleJobOutput => ({
  guide: styleGuide(),
  measures: Array.from({ length: references }, (_, i) => ({
    durationS: 40 + i,
    changesPerMinute: 18.4,
    integratedLufs: -14.2,
    language: "en",
    wordsPerMinute: 200 + i,
    firstWordS: 0.1,
  })),
});
