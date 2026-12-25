import { cueWord, spokenWords } from "./cues.js";
import { numbersIn } from "./steps.js";

const UNITS =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");

/** A word to compare: a small number is the same in letters and in figures. */
export function asFigure(word: string): string {
  const w = cueWord(word);
  if (w === "hundred") return "100";
  if (UNITS.includes(w)) return String(UNITS.indexOf(w));
  const [ten, unit] = w.split("-");
  const tens = TENS.indexOf(ten!);
  if (tens < 0) return w;
  return String((tens + 2) * 10 + (unit ? UNITS.indexOf(unit) : 0));
}

/** The numbers of a text, whether it writes them in figures or in letters. */
export function figuresIn(text: string): Set<string> {
  return new Set([
    ...numbersIn(text),
    ...spokenWords(text)
      .map(asFigure)
      .filter((w) => /^\d+$/.test(w)),
  ]);
}
