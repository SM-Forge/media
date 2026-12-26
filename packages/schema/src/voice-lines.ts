import { z } from "zod";
import type { ScriptOutput } from "./steps.js";

// V12-21, PRD FR-VO-10: a directed voice speaks a text line by line, each
// line with its own direction.

/**
 * The silence after a sentence, as the script asks for it: `quick` runs on,
 * `long` marks a turn, `hold` keeps the viewer waiting for a reveal, `rest`
 * lets the strongest moment sink in (V12-35).
 */
export const PAUSES = ["quick", "normal", "long", "hold", "rest"] as const;
export const Pause = z.enum(PAUSES);
export type Pause = z.infer<typeof Pause>;

/** One line as a directed voice speaks it: a sentence or a few in one breath, how to say it, and the pause after it. */
export const SpokenLine = z.strictObject({
  text: z.string().min(1),
  mood: z.string().min(1).nullable(),
  pause: Pause,
  /** The video's ending: no longer the story, said to the viewer (V12-40). */
  closing: z.literal(true).optional(),
});
export type SpokenLine = z.infer<typeof SpokenLine>;

/** A line shorter than this takes in its neighbour: the engine speaks two words alone unevenly. */
const MIN_LINE_WORDS = 5;
/** Sentences of one mood are one breath up to here: the voice rises and falls over the whole thought. */
const MAX_LINE_WORDS = 16;
const ABBREVIATION = /(?:^|\s)(?:Dr|Mr|Mrs|Ms|St|vs|No|approx)\.$/;

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** The sentences of a text. A colon does not end one, nor does the dot of an abbreviation. */
export function sentences(text: string): string[] {
  const parts = text
    .trim()
    .replaceAll(/\s+/g, " ")
    .split(/(?<=[.!?…]["'”’)]{0,2})\s(?=["'“‘(]{0,2}[\p{Lu}\p{N}])/u)
    .filter(Boolean);
  return parts.reduce<string[]>((done, part) => {
    const last = done.at(-1);
    if (last !== undefined && ABBREVIATION.test(last))
      done[done.length - 1] = `${last} ${part}`;
    else done.push(part);
    return done;
  }, []);
}

/** Without a pause of its own, a sentence that goes on with the one before follows it closely. */
const GOES_ON = /^(?:And|But|So|Then|Or|Because)\b/;

/**
 * A text in the lines a directed voice speaks. `moods` and `pauses` have one
 * entry for each sentence. When the counts differ (the owner edited the
 * text), the moods are spread over it in order, and the pauses, which would
 * fall in the wrong place, follow the sentences instead.
 */
export function speechLines(
  text: string,
  {
    moods = [],
    pauses = [],
  }: {
    moods?: readonly string[] | undefined;
    pauses?: readonly Pause[] | undefined;
  } = {},
): SpokenLine[] {
  const all = sentences(text);
  const lines: { text: string; moods: string[]; pause: Pause }[] = [];
  all.forEach((sentence, i) => {
    const mood = moods[Math.floor((i * moods.length) / all.length)];
    const next = all[i + 1];
    const usual = !next ? "long" : GOES_ON.test(next) ? "quick" : "normal";
    const pause = pauses.length === all.length ? pauses[i]! : usual;
    const open = lines.at(-1);
    const short =
      open !== undefined &&
      (words(open.text) < MIN_LINE_WORDS ||
        (!next && words(sentence) < MIN_LINE_WORDS));
    const oneThought =
      open !== undefined &&
      open.moods.at(-1) === mood &&
      words(open.text) + words(sentence) <= MAX_LINE_WORDS;
    if (
      open &&
      (short || oneThought) &&
      open.pause !== "long" &&
      open.pause !== "hold" &&
      open.pause !== "rest"
    ) {
      open.text += ` ${sentence}`;
      open.pause = pause;
      if (mood && open.moods.at(-1) !== mood) open.moods.push(mood);
    } else lines.push({ text: sentence, moods: mood ? [mood] : [], pause });
  });
  return lines.map((l) => ({
    text: l.text,
    mood: l.moods.length > 0 ? l.moods.join(", then ") : null,
    pause: l.pause,
  }));
}

/**
 * The ending in one breath, whatever its sentences: apart, the question that
 * follows "So, what about you?" climbs again (V12-40).
 */
function closingLine({
  text,
  moods = [],
}: ScriptOutput["sections"][number]): SpokenLine {
  return {
    text: sentences(text).join(" "),
    mood: [...new Set(moods)].join(", then ") || null,
    pause: "long",
    closing: true,
  };
}

/** The lines of a whole script; a line never crosses from one section to the next. */
export function scriptLines(script: ScriptOutput): SpokenLine[] {
  return script.sections.flatMap((s) =>
    s.kind === "cta" ? [closingLine(s)] : speechLines(s.text, s),
  );
}
