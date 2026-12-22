import { z } from "zod";
import { AgentId, Language } from "./common.js";
import { numbersIn, ResearchBrief, ScriptOutput } from "./steps.js";

/** What the script job gets (TRD §7): the approved brief and the channel's style, CTA keyword, language and agent order. */
export const ScriptInput = z.strictObject({
  title: z.string().min(1).max(120),
  language: Language,
  brief: ResearchBrief,
  styleMd: z.string(),
  ctaKeyword: z.string().min(1),
  agentOrder: z.array(AgentId).min(1),
  comment: z.string().min(1).nullable(),
});
export type ScriptInput = z.infer<typeof ScriptInput>;

/**
 * Speaking rate used to turn the timings of PRD FR-SC-2 into word counts
 * before any voice exists (150 words a minute). The voice step measures the
 * real durations later (V1-17).
 */
export const WORDS_PER_SECOND = 2.5;

/** FR-SC-2 timings as word counts, with about a second of slack for the estimate. */
export const SCRIPT_LIMITS = {
  /** Hook: 0–2 s. */
  hookMaxWords: 8,
  /** CTA: the last 3–5 s. */
  ctaWords: [5, 15],
  /** The whole video: 30–90 s (TRD §8). */
  totalWords: [30 * WORDS_PER_SECOND, 90 * WORDS_PER_SECOND],
} as const;

/** FR-SC-2 default structure: hook, context, 3 points, outcome, CTA. */
export const DEFAULT_STRUCTURE = [
  "hook",
  "context",
  "point",
  "point",
  "point",
  "outcome",
  "cta",
] as const;

/**
 * A channel's STYLE.md overrides the default structure (FR-SC-2) with a
 * `Structure` section; the hook still opens and the CTA still closes.
 */
export function hasStructureOverride(styleMd: string): boolean {
  return /^#{1,6}\s*structure\b/im.test(styleMd);
}

export function wordCount(text: string): number {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

// Short words that mark a language; words common to both are left out.
const STOPWORDS: Record<Language, ReadonlySet<string>> = {
  en: new Set(
    "the and is are you your to of that this with for it what how why be can will not do does my we they from but just have has was".split(
      " ",
    ),
  ),
  fr: new Set(
    "le la les et est sont vous votre vos tu ton ta tes de des du un une que qui pour avec dans ce cette ces pas plus mais sur au aux il elle nous je une sans être fait".split(
      " ",
    ),
  ),
};

/**
 * The language a text is written in, from its marker words, or null when
 * there are too few to tell (short or technical text). Used to keep one
 * language per video (PRD FR-SC-3).
 */
export function detectLanguage(text: string): Language | null {
  const words = text.toLowerCase().match(/[\p{L}']+/gu) ?? [];
  const hits = { en: 0, fr: 0 };
  for (const raw of words) {
    // French elisions: "l'alias", "d'abord" count as "le", "de".
    const word = raw.includes("'") ? raw.split("'")[0]! + "e" : raw;
    if (STOPWORDS.en.has(word)) hits.en += 1;
    if (STOPWORDS.fr.has(word)) hits.fr += 1;
  }
  if (hits.en + hits.fr < 3) return null;
  if (hits.en >= 2 * hits.fr) return "en";
  if (hits.fr >= 2 * hits.en) return "fr";
  return null;
}

const LANGUAGE_NAMES: Record<Language, string> = {
  en: "English",
  fr: "French",
};

export interface ScriptIssue {
  path: (string | number)[];
  message: string;
}

/**
 * The rules a script must meet beyond its schema (PRD FR-SC-1…3, FR-RS-1):
 * the hook opens with the chosen variant, the CTA closes with the channel's
 * keyword, the default structure (unless STYLE.md overrides it), the timing
 * budgets, one language throughout, and every number taken from the brief.
 */
export function scriptIssues(
  script: ScriptOutput,
  input: Pick<ScriptInput, "language" | "brief" | "styleMd" | "ctaKeyword">,
): ScriptIssue[] {
  const issues: ScriptIssue[] = [];
  const { sections, hooks } = script;
  const first = sections[0]!;
  const last = sections.at(-1)!;

  if (first.kind !== "hook")
    issues.push({
      path: ["sections", 0],
      message: "the script must open with the hook",
    });
  else if (first.text !== hooks[script.chosenHook]?.text)
    issues.push({
      path: ["sections", 0, "text"],
      message: "the hook section must be the chosen hook",
    });
  if (last.kind !== "cta")
    issues.push({
      path: ["sections", sections.length - 1],
      message: "the script must close with the CTA",
    });
  else if (!last.text.toLowerCase().includes(input.ctaKeyword.toLowerCase()))
    issues.push({
      path: ["sections", sections.length - 1, "text"],
      message: `the CTA must name the keyword ${input.ctaKeyword}`,
    });

  if (!hasStructureOverride(input.styleMd)) {
    const kinds = sections.map((s) => s.kind).join(", ");
    if (kinds !== DEFAULT_STRUCTURE.join(", "))
      issues.push({
        path: ["sections"],
        message: `the default structure is ${DEFAULT_STRUCTURE.join(", ")}; got ${kinds}`,
      });
  }

  hooks.forEach((h, i) => {
    if (wordCount(h.text) > SCRIPT_LIMITS.hookMaxWords)
      issues.push({
        path: ["hooks", i, "text"],
        message: `a hook has at most ${SCRIPT_LIMITS.hookMaxWords} words (0–2 s)`,
      });
  });
  if (last.kind === "cta") {
    const n = wordCount(last.text);
    const [min, max] = SCRIPT_LIMITS.ctaWords;
    if (n < min || n > max)
      issues.push({
        path: ["sections", sections.length - 1, "text"],
        message: `the CTA has ${min}–${max} words (3–5 s); it has ${n}`,
      });
  }
  const total = sections.reduce((sum, s) => sum + wordCount(s.text), 0);
  const [minTotal, maxTotal] = SCRIPT_LIMITS.totalWords;
  if (total < minTotal || total > maxTotal)
    issues.push({
      path: ["sections"],
      message: `the script has ${minTotal}–${maxTotal} words (30–90 s); it has ${total}`,
    });

  const texts: { path: (string | number)[]; text: string }[] = [
    ...hooks.map((h, i) => ({ path: ["hooks", i, "text"], text: h.text })),
    ...sections.map((s, i) => ({
      path: ["sections", i, "text"],
      text: s.text,
    })),
  ];
  for (const { path, text } of texts) {
    const found = detectLanguage(text);
    if (found && found !== input.language)
      issues.push({
        path,
        message: `this reads as ${LANGUAGE_NAMES[found]}; the channel writes ${LANGUAGE_NAMES[input.language]}`,
      });
  }

  const sourced = new Set(input.brief.facts.flatMap((f) => numbersIn(f.claim)));
  for (const { path, text } of texts)
    for (const n of numbersIn(text))
      if (!sourced.has(n))
        issues.push({
          path,
          message: `the number ${n} is not in any fact of the brief`,
        });

  return issues;
}

/** The script schema an agent's answer must meet for this input: the shape plus every rule of `scriptIssues`. */
export function scriptOutputFor(input: ScriptInput) {
  return ScriptOutput.superRefine((script, ctx) => {
    for (const issue of scriptIssues(script, input))
      ctx.addIssue({ code: "custom", ...issue });
  });
}
