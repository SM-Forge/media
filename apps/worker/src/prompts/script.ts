import {
  DEFAULT_STRUCTURE,
  hasStructureOverride,
  SCRIPT_LIMITS,
  type Language,
  type ScriptInput,
} from "@media/schema";

const LANGUAGE_NAMES: Record<Language, string> = {
  en: "English",
  fr: "French",
};

/**
 * The script prompt (PRD FR-SC-1…3). It holds the approved brief, the
 * channel's STYLE.md and CTA keyword, and the owner's comment: no secret.
 */
export function scriptPrompt(input: ScriptInput): string {
  const language = LANGUAGE_NAMES[input.language];
  // What the video can show is the storyboard's matter, not the script's yet.
  const brief = { ...input.brief, visuals: undefined, leftOut: undefined };
  const [ctaMin, ctaMax] = SCRIPT_LIMITS.ctaWords;
  const [minWords, maxWords] = SCRIPT_LIMITS.totalWords;
  const override = hasStructureOverride(input.styleMd);
  const lines = [
    "You are the script step of a pipeline that makes one short vertical video (30–90 s) for a social-media channel.",
    "Write the voice-over script from the research brief below.",
    "",
    `Working title: ${input.title}`,
    `Language: write everything in ${language}, and only in ${language}. Never mix languages, even in one word of a hook.`,
    "",
    "Rules:",
    `- \`hooks\`: 2 or 3 different hook variants of at most ${SCRIPT_LIMITS.hookMaxWords} words each (they are spoken in the first 2 s), each with \`why\` it works.`,
    "- `chosenHook`: the index of the hook you recommend, and `rationale`: why you chose it.",
    override
      ? "- `sections`: follow the Structure section of the channel's STYLE.md; the first section is the chosen hook (kind `hook`) and the last one is the CTA (kind `cta`)."
      : `- \`sections\`, in exactly this order: ${DEFAULT_STRUCTURE.join(", ")}. The first section repeats the chosen hook word for word. Context or problem until about 15 s, then 3 points or steps until about 45 s, then the outcome.`,
    `- The CTA is the last 3–5 s (${ctaMin}–${ctaMax} words) and names the keyword ${input.ctaKeyword}, for example "Comment ${input.ctaKeyword} …".`,
    `- The whole script is ${minWords}–${maxWords} words (about 150 words a minute).`,
    "- Use only facts from the brief. Every number you write must appear in one of its facts; write no other number. Never make a claim listed under `avoid`.",
    "- Write for the ear: short sentences, plain words, no stage directions in the text.",
    "- Each section's `moods`: how to say each of its sentences, one mood per sentence and in their order, in 1 to 6 English words, for example `quietly intrigued`, `dry, slightly amused`, `matter-of-fact`, `warm`. Let them follow the story and change with it. A real person telling a friend: never shouting, never theatrical. Sentences of one thought share their mood.",
    "- Each section's `pauses`: the silence after each of its sentences, one per sentence and in their order: `quick` (it runs on), `normal`, `long` (before a turn), or `hold` (about a second, right before a reveal, at most twice in a script). Vary them as a storyteller does.",
    "- Punctuate for the voice: a comma where a storyteller takes a breath, as in `they waited 45 hours, to find out if it worked`.",
  ];
  if (input.styleMd.trim())
    lines.push(
      "",
      "The channel's STYLE.md (its rules win over the defaults above, except the language and the facts):",
      input.styleMd.trim(),
    );
  lines.push("", "Research brief (JSON):", JSON.stringify(brief, null, 2));
  if (input.comment)
    lines.push(
      "",
      "The owner asked for a new version with this comment; follow it:",
      input.comment,
    );
  lines.push("", "Answer with the JSON object only.");
  return lines.join("\n");
}
