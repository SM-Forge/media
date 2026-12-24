import { z } from "zod";
import type { ScriptOutput } from "./steps.js";

// V12-21, PRD FR-VO-10: a directed voice speaks a text line by line, each
// line with its own direction.

/** One line as a directed voice speaks it: a sentence, or a few short ones, and how to say it. */
export const SpokenLine = z.strictObject({
  text: z.string().min(1),
  mood: z.string().min(1).nullable(),
});
export type SpokenLine = z.infer<typeof SpokenLine>;

/** A line shorter than this takes in its neighbour: the engine speaks two words alone unevenly. */
const MIN_LINE_WORDS = 5;
const ABBREVIATION = /(?:^|\s)(?:Dr|Mr|Mrs|Ms|St|vs|No|approx)\.$/;

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** The sentences of a text. A colon does not end one, nor does the dot of an abbreviation. */
export function sentences(text: string): string[] {
  const parts = text
    .trim()
    .split(/(?<=[.!?…]["'”’)]*)\s+(?=["'“‘(]*[\p{Lu}\p{N}])/u)
    .filter(Boolean);
  return parts.reduce<string[]>((done, part) => {
    const last = done.at(-1);
    if (last !== undefined && ABBREVIATION.test(last))
      done[done.length - 1] = `${last} ${part}`;
    else done.push(part);
    return done;
  }, []);
}

/**
 * A text in the lines a directed voice speaks. `moods` has one mood for each
 * sentence; when the counts differ (the owner edited the text), they are
 * spread over it in order. A line of several sentences goes from mood to mood.
 */
export function speechLines(
  text: string,
  moods: readonly string[] = [],
): SpokenLine[] {
  const all = sentences(text);
  const lines: { text: string; moods: string[] }[] = [];
  all.forEach((sentence, i) => {
    const mood = moods[Math.floor((i * moods.length) / all.length)];
    const open = lines.at(-1);
    const isLast = i === all.length - 1;
    if (
      open &&
      (words(open.text) < MIN_LINE_WORDS ||
        (isLast && words(sentence) < MIN_LINE_WORDS))
    ) {
      open.text += ` ${sentence}`;
      if (mood && open.moods.at(-1) !== mood) open.moods.push(mood);
    } else lines.push({ text: sentence, moods: mood ? [mood] : [] });
  });
  return lines.map((l) => ({
    text: l.text,
    mood: l.moods.length > 0 ? l.moods.join(", then ") : null,
  }));
}

/** The lines of a whole script; a line never crosses from one section to the next. */
export function scriptLines(script: ScriptOutput): SpokenLine[] {
  return script.sections.flatMap((s) => speechLines(s.text, s.moods));
}
