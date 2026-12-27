import type { ScriptOutput } from "./steps.js";
import type { CaptionWord } from "./storyboard.js";
import { spokenWords } from "./cues.js";

// V12-28: when each word of a script will be spoken, about, before the voice
// exists. The storyboard's timing rules are checked on it; the take sets the
// real times. Fitted on three takes of the Studio's own voice: a sentence is
// off by 0.3 s on average.

const WORD_MS = 119;
const LETTER_MS = 33;
const COMMA_MS = 350;
/** The silence after a sentence, by its `pauses` (FR-VO-10). */
const PAUSE_MS = {
  quick: 320,
  normal: 320,
  long: 410,
  hold: 590,
  rest: 2100,
} as const;
/** V12-56: the fixed pause before the ending, before tempo and quiet word edges. */
export const CLOSING_PAUSE_MS = 385;
export const DIRECTED_TEMPO = { own: 1.1, min: 1, max: 1.2 } as const;

export const directedGapMs = (pauseMs: number, tempo: number) =>
  Math.round(pauseMs / tempo) + 150;

/** What a storyboard is composed on: the voice's take, or a guess of it. */
export interface Take {
  audioAssetId: string;
  durationMs: number;
  words: CaptionWord[];
}

/** How long a word takes to say, about. */
export const spokenMs = (word: string) => WORD_MS + LETTER_MS * word.length;

export function guessedTake(script: Pick<ScriptOutput, "sections">): Take {
  const words: CaptionWord[] = [];
  let at = 0;
  for (const [i, section] of script.sections.entries()) {
    let sentence = 0;
    for (const text of spokenWords(section.text)) {
      const startMs = at;
      at += spokenMs(text);
      if (/[.?!…]["»”’)]*$/.test(text))
        at += PAUSE_MS[section.pauses?.[sentence++] ?? "normal"];
      else if (/[,;:]$/.test(text)) at += COMMA_MS;
      words.push({ text, startMs, endMs: at, highlight: false });
    }
    const last = words.at(-1);
    if (last && script.sections[i + 1]?.kind === "cta") {
      last.endMs = last.startMs + spokenMs(last.text);
      at = last.endMs + directedGapMs(CLOSING_PAUSE_MS, DIRECTED_TEMPO.own);
    }
  }
  return { audioAssetId: "guessed", durationMs: Math.max(1, at), words };
}
