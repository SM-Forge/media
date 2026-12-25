import {
  ENDING_STYLES,
  ENDINGS,
  hasStructureOverride,
  HOOK_KINDS,
  HOOKS,
  SCRIPT_LIMITS,
  SECTION_COUNT,
  SECTION_ROLES,
  STORIES,
  STORY_SHAPES,
  styleForStory,
  VARIETY,
  type Ending,
  type Language,
  type RecentScript,
  type ScriptInput,
} from "@media/schema";

const LANGUAGE_NAMES: Record<Language, string> = {
  en: "English",
  fr: "French",
};

/** Openings and filler every AI script has; the viewer has heard them all. */
const WORN_OUT = [
  "did you know",
  "in this video",
  "here's the thing",
  "but here's the kicker",
  "let that sink in",
  "imagine",
  "what if I told you",
  "it's not just X, it's Y",
];

/** FR-SC-4: what the channel's last `n` videos used, so not again now. */
function resting<T extends string>(
  recent: readonly RecentScript[],
  n: number,
  used: (video: RecentScript) => T | undefined,
): ReadonlySet<T> {
  return new Set(
    recent
      .slice(0, n)
      .map(used)
      .filter((x) => x !== undefined),
  );
}

/** A family as the agent reads it, without what is resting. */
const family = <T extends string>(
  members: readonly T[],
  rest: ReadonlySet<T>,
  line: (member: T) => string,
): string[] =>
  members.filter((m) => !rest.has(m)).map((m) => `  - \`${m}\`: ${line(m)}`);

/**
 * The script prompt (PRD FR-SC-1…4). It holds the approved brief, the
 * channel's STYLE.md and CTA keyword, what its last videos used, and the
 * owner's comment: no secret.
 */
export function scriptPrompt(input: ScriptInput): string {
  const language = LANGUAGE_NAMES[input.language];
  // Of what the research can show, the script needs what it is, not its file.
  const { visuals = [], ...rest } = input.brief;
  const brief = { ...rest, leftOut: undefined };
  const [ctaMin, ctaMax] = SCRIPT_LIMITS.ctaWords;
  const [minWords, maxWords] = SCRIPT_LIMITS.totalWords;
  const [minSections, maxSections] = SECTION_COUNT;
  const override = hasStructureOverride(input.styleMd);
  // The owner's comment may ask for what the last videos did: nothing rests then.
  const recent = input.comment === null ? (input.recent ?? []) : [];
  const shapes = resting(recent, VARIETY.shape, (v) => v.shape);
  const hooks = resting(recent, VARIETY.hook, (v) => v.hookKind);
  const endings = new Set<Ending>(
    resting(recent, VARIETY.ending, (v) => v.ending),
  );
  // FR-SC-5: only the owner knows what they can send.
  if (input.comment === null) endings.add("offer");

  const lines = [
    "You are the script step of a pipeline that makes one short vertical video (30–90 s) for a social-media channel.",
    "Write the voice-over script from the research brief below. It is a story told by one person to one friend, not a summary of the brief.",
    "",
    `Working title: ${input.title}`,
    `Language: write everything in ${language}, and only in ${language}. Never mix languages, even in one word of a hook.`,
    "",
    "First choose the story. Read the facts and find what is alive in them: what happened, what surprises, what someone wanted, what the viewer has wrong. Then take the shape these facts already have. Never bend a fact, or invent a person, a scene, a feeling or a belief, to fill a shape.",
    "- `story.shape` is one of:",
    ...family(
      STORY_SHAPES,
      shapes,
      (s) => `for when ${STORIES[s].fits} ${STORIES[s].beats}`,
    ),
    "- `story.why`: one or two plain sentences for the owner: what in these facts calls for this story, and what came closest. No code names such as `how_to`.",
    "",
    "Then the hooks and the ending.",
    `- \`hooks\`: 2 or 3 hooks of different kinds, at most ${SCRIPT_LIMITS.hookMaxWords} words each, 5 to 8 is better (count the words of every hook), each with \`why\` it works. Most viewers who leave do it in the second second: the hook says the most surprising thing in its plainest form, and someone who knows nothing of the subject understands it at once. A statement, not a question. Kinds:`,
    ...family(HOOK_KINDS, hooks, (h) => HOOKS[h].how),
    "- `chosenHook`: the index of the hook you recommend, and `rationale`: why you chose it. In both `why` and `rationale`, talk about the viewer, to someone who has not read these rules: quote a hook, never give its index or its word count.",
    `- \`ending\`: how the last 3–5 s (${ctaMin}–${ctaMax} words) turn the story to the viewer. It belongs to this story: it would make no sense under another video. It is said like the rest, by one person to one friend: a light question or a last thought that makes them want to answer, in words they would really use. Never ask for a like, a follow or a share. Kinds:`,
    ...family(ENDINGS, endings, (e) => ENDING_STYLES[e].how),
    input.comment === null
      ? "- There is nothing to send to viewers: never ask them to comment a keyword, and never promise them anything."
      : `- Only an \`offer\` asks viewers to comment the keyword ${input.ctaKeyword}, in capitals; no other ending names it.`,
    "",
    "Then write `sections`. The first is the chosen hook, word for word (kind `hook`); the last is the ending (kind `cta`).",
    override
      ? "- Between them, follow the Structure section of the channel's STYLE.md. Pick for each part the kind that says what it does:"
      : `- Between them, the sections the story needs, ${minSections}–${maxSections} in all. Pick for each the kind that says what it does:`,
    ...Object.entries(SECTION_ROLES).map(
      ([kind, role]) => `  - \`${kind}\`: ${role}`,
    ),
  ];
  if (!override)
    lines.push(
      "- Each shape needs these kinds, in this order; add others between them where the story asks for it:",
      ...family(STORY_SHAPES, shapes, (s) => STORIES[s].spine.join(", ")),
    );
  lines.push(
    `- The whole script is ${minWords}–${maxWords} words (about 150 words a minute). Aim for 110–170. Each section has at least 5 words.`,
    "",
    "How to write it:",
    "- The second sentence adds something new; it never explains or repeats the hook. By the third, the viewer knows what they are waiting for.",
    "- One thread. Before you write, pick the 4 to 7 facts it hangs on and drop the others: the brief holds far more than one video, and its `angle` may hold two or three; keep one. Each section follows from the last by `but` or `so`, never by `also`. Leave out every fact that does not serve the thread, even the best one: a second story, or an example after the point is made, is another video.",
    "- Concrete before abstract: people, places, objects and gestures that are in the facts. A number comes with what makes it felt. Three or four numbers in a whole script are plenty, never two in one sentence.",
    "- A name, a date, a place, a title or an institution only when the story turns on it: `a researcher` is often enough. One person the viewer can follow is better than three they cannot.",
    "- Keep something back. What the hook opens is answered late, and it is answered.",
    "- Write for the ear: spoken words, most sentences under 10 words, some of 3, a longer one now and then. Say what happened the way it would be said across a table, not the way the source wrote it. No stage directions in the text.",
    `- None of these, nor their cousins: ${WORN_OUT.map((w) => `"${w}"`).join(", ")}. No rhetorical question followed by its answer.`,
    "- On a death or a disaster, be sober, to the last word: no joke, no wordplay, and an ending that never makes a game of it.",
    "- Use only facts from the brief. Every number you write, in digits or in words, must appear in one of its facts; write no other number. Never make a claim listed under `avoid`.",
    "- Then read it once as a stranger about to swipe, count its words, and cut what they would not miss.",
    "",
    "How it is said:",
    "- Each section's `moods`: how to say each of its sentences, one mood per sentence and in their order, in 1 to 6 English words, for example `quietly intrigued`, `dry, slightly amused`, `matter-of-fact`, `warm`. Let them follow the story and change with it. A real person telling a friend: never shouting, never theatrical. Sentences of one thought share their mood.",
    "- Each section's `pauses`: the silence after each of its sentences, one per sentence and in their order: `quick` (it runs on), `normal`, `long` (before a turn), or `hold` (about a second, right before a reveal, at most twice in a script). Vary them as a storyteller does.",
    "- Punctuate for the voice: a comma where a storyteller takes a breath, as in `they waited 45 hours, to find out if it worked`.",
  );
  if (recent.length > 0)
    lines.push(
      "",
      "The channel's last videos, newest first. This one must not feel like any of them: another way in, other turns of phrase, and a hook that does not start with the same words:",
      ...recent.map((v) => `- ${JSON.stringify(v.hook)} (${v.title})`),
    );
  const styleMd = (
    override ? input.styleMd : styleForStory(input.styleMd)
  ).trim();
  if (styleMd)
    lines.push(
      "",
      override
        ? "The channel's STYLE.md (its rules win over the defaults above, except the language, the facts and the ending):"
        : "The channel's STYLE.md. Its rules on the voice and the length win over the defaults above, except the language and the facts; for a length, take the low end of its range. The order of the parts, the ending and the turns of phrase are the story's, never the guide's:",
      styleMd,
    );
  if (visuals.length > 0)
    lines.push(
      "",
      "What the video can show, found by the research. Where it helps, write so that the picture proves the words or finishes the sentence; never describe a picture, and never take a fact or a number from this list:",
      ...visuals.map((v) => `- ${v.kind}: ${JSON.stringify(v.shows)}`),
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
