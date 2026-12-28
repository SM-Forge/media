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

const SCALES: Record<string, number> = {
  thousand: 1e3,
  million: 1e6,
  billion: 1e9,
  trillion: 1e12,
};
/** From here on a number written in letters is a figure, and no "two of them". */
const SMALLEST = 13;

/**
 * The numbers a text writes in letters, from thirteen on, with their value:
 * "fifty-seven thousand" is 57000, "nineteen sixty-two" the year 1962. A bare
 * "a hundred" or "a million" is a manner of speaking.
 */
export function lettersIn(text: string): { value: number; words: string }[] {
  const words = text.toLowerCase().match(/[a-z]+|[^\sa-z-]/g) ?? [];
  const found: { value: number; words: string }[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const start = i;
    let [total, now] = [0, 0];
    let seen = false;
    for (; i < words.length; i += 1) {
      const w = words[i]!;
      const unit = UNITS.indexOf(w);
      const ten = TENS.indexOf(w) < 0 ? -1 : (TENS.indexOf(w) + 2) * 10;
      const small = Math.max(unit, ten);
      if (small >= 0) {
        // "nineteen" "sixty": the two halves of a year.
        const fits = small < 10 ? now % 10 === 0 : now % 100 === 0;
        if (fits) now += small;
        else if (now >= 10 && now < 100 && small >= 10) now = now * 100 + small;
        else break;
      } else if (seen && w === "hundred") now *= 100;
      else if (seen && SCALES[w]) {
        total += now * SCALES[w];
        now = 0;
      } else if (!(
        seen &&
        w === "and" &&
        /^(hundred|thousand)$/.test(words[i - 1]!)
      ))
        break;
      seen = true;
    }
    if (!seen) continue;
    const said = words.slice(start, i).join(" ").replace(/ and$/, "");
    if (total + now >= SMALLEST)
      found.push({ value: total + now, words: said });
    i -= 1;
  }
  return found;
}
