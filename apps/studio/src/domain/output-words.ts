import {
  FILM_BREAKS,
  PLATFORM_LABELS,
  postTexts,
  sceneName,
  sceneText,
  SECTION_LABELS,
  STEP_OUTPUTS,
  timecode,
  type StepKind,
} from "@media/schema";
import type { z } from "zod";

// PRD FR-PL-7: what a step made as lines a person reads, to compare two of its
// versions. What has no words (a file, a crop, a millisecond) is not in them.

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** A sentence for each line, so that one new sentence is not a new text. */
const lines = (label: string, text: string): string[] =>
  text
    .split(/\n+|(?<=[.!?…])\s+/)
    .filter((part) => part.trim())
    .map((part) => `${label}: ${part.trim()}`);

type Output<K extends StepKind> = z.infer<(typeof STEP_OUTPUTS)[K]>;

const WORDS: { [K in StepKind]: (made: Output<K>) => string[] } = {
  topic: ({ title }) => [`Title: ${title}`],
  research: ({ angle, facts, sources, visuals, avoid, app }) => [
    ...lines("Angle", angle),
    ...(sources ? [`The main point: ${sources.point}`] : []),
    ...(sources?.sides ?? []).map((s) => `A source says: ${s.says}`),
    ...facts.map((f) => `Fact: ${f.claim} (${f.source})`),
    ...(visuals ?? []).map((v) => `Picture: ${v.shows}`),
    ...avoid.map((a) => `Do not say: ${a}`),
    ...(app
      ? [
          `Who the app is for: ${app.targetUser}`,
          ...app.features.map((f) => `What it does: ${f}`),
          ...app.benefits.map((b) => `What people gain: ${b}`),
          ...app.keyScreens.map((s) => `Screen to show: ${s}`),
        ]
      : []),
  ],
  script: ({ hooks, chosenHook, sections, sums }) => [
    ...hooks.map((h, i) => `Hook ${i + 1}: ${h.text}`),
    `Chosen: hook ${chosenHook + 1}`,
    ...sections.flatMap(({ kind, text, moods }) => [
      ...lines(SECTION_LABELS[kind], text),
      ...(moods?.length
        ? [`${SECTION_LABELS[kind]}, how it is said: ${moods.join(" · ")}`]
        : []),
    ]),
    ...(sums ?? []).map((s) => `Worked out: ${s.number}, from ${s.how}`),
  ],
  storyboard: ({ plan, sceneRequests }) => [
    // Its time on a line of its own: a scene that only got shorter is not a new one.
    ...plan.scenes.flatMap((s) => [
      `${sceneName(s.scene)}: ${sceneText(s.props) || "no text on screen"}`,
      `${sceneName(s.scene)} lasts: ${seconds(s.durationMs)}`,
    ]),
    ...sceneRequests.map((r) => `Scene asked for: ${r.description}`),
  ],
  voice: ({ durationMs, wordsPerMinute, words }) => [
    `Length: ${seconds(durationMs)}`,
    ...(wordsPerMinute ? [`Speed: ${wordsPerMinute} words a minute`] : []),
    ...lines("Says", words.map((w) => w.text).join(" ")),
  ],
  preview: ({ storyboardStepVersion, voiceStepVersion, sounds }) => [
    `Made with: storyboard v${storyboardStepVersion}`,
    `Made with: voice v${voiceStepVersion}`,
    ...(sounds ?? []).map(
      ({ atMs, hear, choices, chosen }) =>
        `Sound at ${timecode(atMs)}: ${hear}, ${chosen === null ? "silent" : `“${choices[chosen]!.title}”`}`,
    ),
  ],
  thumbnail: (made) =>
    made.type === "options"
      ? [
          `Chosen: option ${made.choice.option + 1}`,
          ...made.options.flatMap((o, i) => [
            `Option ${i + 1}: ${o.idea}`,
            `Option ${i + 1}, its words: ${o.words.join(" / ")}`,
          ]),
        ]
      : ["No thumbnail: a plain title card"],
  final: ({ durationMs, integratedLufs, checks, broken }) => [
    `Length: ${seconds(durationMs)}`,
    `Loudness: ${integratedLufs} LUFS`,
    ...(broken ?? []).map(
      (b) => `Broken at ${timecode(b.atMs)}: ${FILM_BREAKS[b.what]}`,
    ),
    ...(checks?.findings ?? []).map(
      (f) => `To look at, ${timecode(f.atMs)}: ${f.what}`,
    ),
  ],
  publish_pack: ({ coverTitle, posts, hashtags, ctaKeyword }) => [
    `Title on the cover: ${coverTitle}`,
    ...postTexts(posts, hashtags).flatMap((p) =>
      lines(`${PLATFORM_LABELS[p.platform]} ${p.field}`, p.body),
    ),
    `Hashtags: ${hashtags.join(" ")}`,
    ...(ctaKeyword === null ? [] : [`Keyword: ${ctaKeyword}`]),
  ],
};

/** Null when there is none, or in a form from before that nothing reads any more. */
export function outputWords<K extends StepKind>(
  kind: K,
  output: unknown,
): string | null {
  const made = STEP_OUTPUTS[kind].safeParse(output);
  if (!made.success) return null;
  return WORDS[kind](made.data as Output<K>)
    .map((line) => line.replaceAll(/\s*\n\s*/g, " "))
    .join("\n");
}
