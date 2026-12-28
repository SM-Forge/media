import { z } from "zod";
import { AgentId, Language } from "./common.js";
import { numbersIn, ResearchBrief, ScriptOutput } from "./steps.js";
import { lettersIn } from "./figures.js";
import {
  figuresMeant,
  numbersOfSums,
  quantitiesIn,
  sumIssues,
} from "./sums.js";
import {
  ENDINGS,
  HOOK_KINDS,
  STORIES,
  STORY_SHAPES,
  VARIETY,
  type SectionKind,
} from "./stories.js";

/** What an earlier video of the channel used (FR-SC-4); a script from before V12-23 only has its hook. */
export const RecentScript = z.strictObject({
  title: z.string(),
  hook: z.string(),
  hookKind: z.enum(HOOK_KINDS).optional(),
  shape: z.enum(STORY_SHAPES).optional(),
  ending: z.enum(ENDINGS).optional(),
  /** The words of its ending (V12-40). */
  closing: z.string().optional(),
});
export type RecentScript = z.infer<typeof RecentScript>;

/** What the script job gets (TRD §7): the approved brief and the channel's style, CTA keyword, language and agent order. */
export const ScriptInput = z.strictObject({
  title: z.string().min(1).max(120),
  language: Language,
  brief: ResearchBrief,
  styleMd: z.string(),
  ctaKeyword: z.string().min(1),
  agentOrder: z.array(AgentId).min(1),
  comment: z.string().min(1).nullable(),
  /** FR-SC-4: the channel's last videos, newest first, as they stood when the job started. */
  recent: z.array(RecentScript).max(VARIETY.memory).optional(),
  /** V14-7: a number in letters needs its source too, and 1.5 is no source for 15. Set when the job starts, for a video of the Autopilot. */
  letters: z.literal(true).optional(),
});
export type ScriptInput = z.infer<typeof ScriptInput>;

/**
 * Speaking rate used to turn the timings of PRD §3.5 into word counts
 * before any voice exists (150 words a minute). The voice step measures the
 * real durations later (V1-17).
 */
export const WORDS_PER_SECOND = 2.5;

/** PRD §3.5 timings as word counts, with about a second of slack for the estimate. */
export const SCRIPT_LIMITS = {
  /** Hook: about 3 s; the one the owner approved as the model has 9 words. */
  hookMaxWords: 10,
  /** CTA: the last 3–6 s, the few words that turn to the viewer included (V12-40). */
  ctaWords: [5, 18],
  /** The whole video: 30–90 s (TRD §8). */
  totalWords: [30 * WORDS_PER_SECOND, 90 * WORDS_PER_SECOND],
} as const;

/** How many sections a script has: the hook, the story, the call to action. */
export const SECTION_COUNT = [4, 12] as const;

/**
 * A channel's STYLE.md can fix the order of the parts (FR-SC-2) with a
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

/**
 * Whether the script asks viewers to comment the channel's keyword: only when
 * something is sent in return (FR-SC-5). Keywords are in capitals, so the
 * plain word (`git`) in a question is not one.
 */
export function asksForKeyword(script: ScriptOutput, keyword: string): boolean {
  const text = script.sections.at(-1)?.text ?? "";
  const words: string[] = text.match(/[\p{L}\p{N}_]+/gu) ?? [];
  return words.includes(keyword.toUpperCase());
}

export interface ScriptIssue {
  path: (string | number)[];
  message: string;
}

/** Whether `spine` is in `kinds`, in its order, with anything in between. */
function follows(
  kinds: readonly SectionKind[],
  spine: readonly SectionKind[],
): boolean {
  let next = 0;
  for (const kind of kinds) if (kind === spine[next]) next += 1;
  return next === spine.length;
}

/**
 * The rules a script must meet beyond its schema (PRD FR-SC-1…3, FR-RS-1):
 * the hook opens with the chosen variant, the CTA closes, with the channel's
 * keyword only for an offer (FR-SC-5), the sections its story cannot do without (unless STYLE.md fixes
 * the order), the timing budgets, one language throughout, and every number taken from the brief
 * or worked out from it (FR-SC-6).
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
  else if (script.ending) {
    // A script from before the families (V12-23) is left as it was.
    const offers = script.ending === "offer";
    if (offers !== asksForKeyword(script, input.ctaKeyword))
      issues.push({
        path: ["sections", sections.length - 1, "text"],
        message: offers
          ? `an offer must name the keyword ${input.ctaKeyword}`
          : `only an offer asks for the keyword ${input.ctaKeyword}`,
      });
  }

  const { story } = script;
  if (story && !hasStructureOverride(input.styleMd)) {
    const { spine } = STORIES[story.shape];
    const kinds = sections.map((s) => s.kind);
    if (!follows(kinds, spine))
      issues.push({
        path: ["sections"],
        message: `the story ${story.shape} needs ${spine.join(", ")}, in this order; got ${kinds.join(", ")}`,
      });
    const [min, max] = SECTION_COUNT;
    if (kinds.length < min || kinds.length > max)
      issues.push({
        path: ["sections"],
        message: `a script has ${min}–${max} sections; it has ${kinds.length}`,
      });
  }

  hooks.forEach((h, i) => {
    if (wordCount(h.text) > SCRIPT_LIMITS.hookMaxWords)
      issues.push({
        path: ["hooks", i, "text"],
        message: `a hook has at most ${SCRIPT_LIMITS.hookMaxWords} words (about 3 s)`,
      });
  });
  if (last.kind === "cta") {
    const n = wordCount(last.text);
    const [min, max] = SCRIPT_LIMITS.ctaWords;
    if (n < min || n > max)
      issues.push({
        path: ["sections", sections.length - 1, "text"],
        message: `the CTA has ${min}–${max} words (3–6 s); it has ${n}`,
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

  const facts = input.brief.facts.map((f) => f.claim);
  const sums = script.sums ?? [];
  issues.push(...sumIssues(sums, facts));
  const sourced = new Set([
    ...facts.flatMap(numbersIn),
    ...numbersOfSums(sums),
  ]);
  for (const { path, text } of texts)
    for (const n of numbersIn(text))
      if (!sourced.has(n))
        issues.push({
          path,
          message: `the number ${n} is not in any fact of the brief, nor worked out from one`,
        });

  // V12-35: a second long silence would only be a hole.
  const rests = sections.flatMap((s) => s.pauses ?? []);
  if (rests.filter((p) => p === "rest").length > 1)
    issues.push({
      path: ["sections"],
      message: "the pause `rest` comes once at most",
    });

  return issues;
}

/** The first words of a hook, as the ear compares them. */
const opening = (hook: string): string =>
  (hook.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [])
    .slice(0, VARIETY.openingWords)
    .join(" ");

/**
 * Where a script repeats what the channel's last videos used (FR-SC-4): the
 * same story, the same kind of hook, the same ending, or a hook that starts
 * with the same words. Never a reason to refuse the owner's own edit.
 */
export function repeatIssues(
  script: ScriptOutput,
  recent: readonly RecentScript[],
): ScriptIssue[] {
  const issues: ScriptIssue[] = [];
  const hook = script.hooks[script.chosenHook]!;
  const last = (n: number, same: (video: RecentScript) => boolean) =>
    recent.slice(0, n).find(same)?.title;

  const { story, ending } = script;
  const told =
    story && last(VARIETY.shape, (video) => video.shape === story.shape);
  if (told !== undefined)
    issues.push({
      path: ["story", "shape"],
      message: `the same kind of story as “${told}”`,
    });
  const opened =
    hook.kind && last(VARIETY.hook, (video) => video.hookKind === hook.kind);
  if (opened !== undefined)
    issues.push({
      path: ["chosenHook"],
      message: `the same kind of hook as “${opened}”`,
    });
  const said = last(
    VARIETY.memory,
    (video) => opening(video.hook) === opening(hook.text),
  );
  if (said !== undefined)
    issues.push({
      path: ["hooks", script.chosenHook, "text"],
      message: `the hook starts with the same words as “${said}”`,
    });
  const closed =
    ending && last(VARIETY.ending, (video) => video.ending === ending);
  if (closed !== undefined)
    issues.push({
      path: ["ending"],
      message: `the same kind of ending as “${closed}”`,
    });
  const cta = script.sections.at(-1);
  const turned =
    cta?.kind === "cta" &&
    last(
      VARIETY.memory,
      (video) =>
        video.closing !== undefined &&
        opening(video.closing) === opening(cta.text),
    );
  if (typeof turned === "string")
    issues.push({
      path: ["sections", script.sections.length - 1, "text"],
      message: `the ending starts with the same words as “${turned}”`,
    });
  return issues;
}

/** What a script made since V12-23 must also say about itself (FR-SC-2). */
function familyIssues(script: ScriptOutput): ScriptIssue[] {
  const issues: ScriptIssue[] = [];
  if (!script.story)
    issues.push({ path: ["story"], message: "the script must name its story" });
  if (!script.ending)
    issues.push({
      path: ["ending"],
      message: "the script must name its ending",
    });
  const kinds = script.hooks.map((h) => h.kind);
  if (kinds.includes(undefined))
    issues.push({ path: ["hooks"], message: "every hook must name its kind" });
  else if (new Set(kinds).size < kinds.length)
    issues.push({
      path: ["hooks"],
      message: "the hooks must be of different kinds",
    });
  return issues;
}

/**
 * The script schema a job's answer must meet for this input: the shape plus
 * every rule of `scriptIssues`. An input with a memory (FR-SC-4) also wants
 * the story, the hooks and the ending named.
 */
export function scriptOutputFor(input: ScriptInput) {
  return ScriptOutput.superRefine((script, ctx) => {
    const issues = scriptIssues(script, input);
    if (input.recent) issues.push(...familyIssues(script));
    for (const issue of issues) ctx.addIssue({ code: "custom", ...issue });
  });
}

/** Every number `texts` name, in figures or in letters, with all it can mean. */
const namedIn = (texts: readonly string[]): Set<number | string> =>
  new Set(
    texts.flatMap((text) => [
      ...figuresMeant(text).flatMap((f) => f.means),
      ...quantitiesIn(text),
      ...lettersIn(text, true).map((n) => n.value),
    ]),
  );

/**
 * V14-7 (FR-AP-3): the numbers of a script that no fact and no calculation has,
 * by their value: those in letters, and the figures `scriptIssues` lets pass
 * because it takes 1.5 for 15. Only asked of an agent for a video of the
 * Autopilot (`letters`): by hand the owner reads the script. Letters only in
 * English, the one language whose numbers are read here.
 */
export function letteredIssues(
  script: ScriptOutput,
  input: Pick<ScriptInput, "language" | "brief">,
): ScriptIssue[] {
  const facts = input.brief.facts.map((f) => f.claim);
  const sums = script.sums ?? [];
  const given = [
    ...facts,
    ...sums.map((s) => `${s.number} ${s.assumes ?? ""}`),
  ];
  const known = namedIn(given);
  const passed = new Set(given.flatMap(numbersIn));
  const unknown = (path: ScriptIssue["path"], number: string) => ({
    path,
    message: `the number ${number} is not in any fact of the brief, nor worked out from one`,
  });
  const figures = (path: ScriptIssue["path"], text: string) =>
    figuresMeant(text)
      .filter(({ figure }) => numbersIn(figure).every((n) => passed.has(n)))
      .filter(({ means }) => !means.some((n) => known.has(n)))
      .map(({ figure }) => unknown(path, figure));
  const told = new Set(sumIssues(sums, facts).map((i) => i.message));
  return [
    ...sumIssues(sums, facts, namedIn(facts)).filter(
      (i) => !told.has(i.message),
    ),
    ...script.hooks.flatMap((h, i) => figures(["hooks", i, "text"], h.text)),
    ...script.sections.flatMap(({ text }, i) => {
      const path = ["sections", i, "text"];
      const letters = input.language === "en" ? lettersIn(text) : [];
      return [
        ...figures(path, text),
        ...letters
          .filter((n) => !known.has(n.value))
          .map(({ words }) => unknown(path, `"${words}"`)),
      ];
    }),
  ];
}

/**
 * What the worker asks of the agent: `scriptOutputFor`, nothing the last
 * videos used, and no offer: only the owner knows what they can send
 * (FR-SC-5). When their comment asked for this version, their wish wins, and
 * the Studio flags a repeat.
 */
export function freshScriptFor(input: ScriptInput) {
  return scriptOutputFor(input).superRefine((script, ctx) => {
    if (input.letters)
      for (const issue of letteredIssues(script, input))
        ctx.addIssue({ code: "custom", ...issue });
    if (input.comment !== null) return;
    if (script.ending === "offer")
      ctx.addIssue({
        code: "custom",
        path: ["ending"],
        message: "there is nothing to send: choose another ending",
      });
    for (const issue of repeatIssues(script, input.recent ?? []))
      ctx.addIssue({ code: "custom", ...issue });
  });
}
