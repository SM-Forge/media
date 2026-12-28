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

const SCALES = ["thousand", "million", "billion", "trillion"];
/** From here on a number written in letters is a figure, and no "two of them". */
const SMALLEST = 13;
/** A number is in it, but not one that can be read alone: "eighties", "two thirds", "twenty-first", "thousands of". */
const UNCLEAR =
  /^(half|halves|quarters?|dozens?|score|tens|first|second|thirds?|fourths?|fifths?|sixths?|sevenths?|eighths?|ninths?|tenths?|elevenths?|twelfths?|(thir|four|fif|six|seven|eigh|nine)teenths?|(twen|thir|for|fif|six|seven|eigh|nine)tie(s|th|ths)|(hundred|thousand|million|billion|trillion)(s|ths?))$/;
const JOINS = ["and", "a", "point", "oh"];

const isScale = (w: string | undefined) => SCALES.includes(w ?? "");
const isBig = (w: string | undefined) => w === "hundred" || isScale(w);
const smallOf = (w: string | undefined): number => {
  const ten = TENS.indexOf(w ?? "");
  return ten < 0 ? UNITS.indexOf(w ?? "") : (ten + 2) * 10;
};
const isNumber = (w: string | undefined) => smallOf(w) >= 0 || isBig(w);

/** "seven", "nineteen", "sixty", "sixty-two"; undefined when it is anything else. */
function underHundred(words: readonly string[]): number | undefined {
  const [first, second] = words.map(smallOf);
  if (first === undefined || first < 0) return undefined;
  if (words.length === 1) return first;
  const joined =
    words.length === 2 && first >= 20 && second! > 0 && second! < 10;
  return joined ? first + second! : undefined;
}

/** "two hundred and fifty", "nineteen hundred". */
function underScale(words: readonly string[]): number | undefined {
  const at = words.indexOf("hundred");
  if (at < 0) return underHundred(words);
  const many =
    at === 1 && words[0] === "a" ? 1 : underHundred(words.slice(0, at));
  const rest = words.slice(at + (words[at + 1] === "and" ? 2 : 1));
  const more = rest.length > 0 ? underHundred(rest) : 0;
  return many && more !== undefined ? many * 100 + more : undefined;
}

/** The value of a whole number: its groups, each with a smaller scale than the one before. */
function whole(words: readonly string[]): number | undefined {
  let total = 0;
  let from = 0;
  let last = SCALES.length;
  for (const [i, w] of words.entries()) {
    const scale = SCALES.indexOf(w);
    if (scale < 0) continue;
    const group = words.slice(from, i);
    const many = group.length === 1 && group[0] === "a" ? 1 : underScale(group);
    if (!many || scale >= last) return undefined;
    total += many * 1000 ** (scale + 1);
    last = scale;
    from = i + 1;
  }
  if (from === words.length) return from > 0 ? total : undefined;
  const rest = words.slice(from + (from > 0 && words[from] === "and" ? 1 : 0));
  const more = underScale(rest);
  return more === undefined ? undefined : total + more;
}

/** "one point five million": its digits one by one, then its scale. */
function decimal(words: readonly string[]): number | undefined {
  const at = words.indexOf("point");
  const scaled = isScale(words.at(-1));
  const before = whole(words.slice(0, at));
  const digits = words
    .slice(at + 1, scaled ? -1 : undefined)
    .map((w) => (w === "oh" ? 0 : UNITS.indexOf(w)));
  if (before === undefined || digits.length === 0) return undefined;
  if (digits.some((d) => d < 0 || d > 9)) return undefined;
  const power = scaled ? (SCALES.indexOf(words.at(-1)!) + 1) * 3 : 0;
  return Number(`${before}.${digits.join("")}e${power}`);
}

/** "nineteen sixty-two", "nineteen oh five", "twenty twenty". */
function year(words: readonly string[]): number | undefined {
  const century = smallOf(words[0]);
  if (century < SMALLEST || century > 20) return undefined;
  const oh = words[1] === "oh";
  const rest = underHundred(words.slice(oh ? 2 : 1));
  if (rest === undefined || rest === 0 || oh !== rest < 10) return undefined;
  return century * 100 + rest;
}

interface Lettered {
  value: number;
  words: string;
}

/**
 * The numbers a text writes in letters, from thirteen on, with their value:
 * "fifty-seven thousand" is 57000, "nineteen sixty-two" the year 1962. What can
 * be read in two ways, or not as one number, is left out: "fifty-fifty", "the
 * nineteen eighties", "twenty-four seven". So is a manner of speaking, a bare
 * "a hundred" or "a million", unless `loose` asks for whatever could be meant.
 */
export function lettersIn(text: string, loose = false): Lettered[] {
  const words = text.toLowerCase().match(/[a-z]+|-|\d+|[^\s\w-]/g) ?? [];
  const found: Lettered[] = [];
  /** What the last number was, for "fifty to sixty thousand". */
  let last: { value: number; at: number; end: number } | undefined;
  for (let i = 0; i < words.length; i += 1) {
    if (!isNumber(words[i]) && !UNCLEAR.test(words[i]!)) continue;
    // It takes in all that could be part of it, then gives back loose joins.
    let start = i;
    if (words[i - 1] === "a" && isBig(words[i])) start -= 1;
    let end = i + 1;
    const part = (w: string | undefined) =>
      w !== undefined &&
      (w === "-" || JOINS.includes(w) || isNumber(w) || UNCLEAR.test(w));
    while (part(words[end])) end += 1;
    while (words[end - 1] === "-" || JOINS.includes(words[end - 1]!)) end -= 1;
    const run = words.slice(start, end);
    const nextTo = [words[start - 1], words[end]];
    i = end - 1;
    if (
      run.some((w) => UNCLEAR.test(w)) ||
      nextTo.some((w) => /^\d/.test(w ?? ""))
    )
      continue;
    // "twenty and thirty" are two numbers; "a hundred and fifty" is one.
    let from = 0;
    for (let k = 0; k <= run.length; k += 1) {
      const splits =
        k === run.length || (run[k] === "and" && !isBig(run[k - 1]));
      if (!splits) continue;
      const its = run.slice(from, k);
      const at = start + from;
      from = k + 1;
      const plain = its.filter((w) => w !== "-");
      const halves = its.findIndex(
        (w, n) => w === "-" && smallOf(its[n - 1]) < 20,
      );
      const value = plain.includes("point")
        ? decimal(plain)
        : (whole(plain) ?? (halves < 0 ? year(plain) : undefined));
      if (value === undefined) {
        last = undefined;
        continue;
      }
      // "fifty to sixty thousand": the first one may be in thousands too.
      const scale = SCALES.indexOf(plain.at(-1)!);
      if (
        last &&
        scale >= 0 &&
        at - last.end === 1 &&
        ["to", "or", "and", "-"].includes(words[last.end]!)
      ) {
        const small = found.at(-1);
        if (small && small.value === last.value && last.value < 1000)
          found.pop();
        if (loose)
          found.push(
            { value: last.value, words: "" },
            { value: last.value * 1000 ** (scale + 1), words: "" },
          );
      }
      last = { value, at, end: start + k };
      const manner = plain[0] === "a" && plain.slice(1).every(isBig);
      // "the fifty one could see": one of them, or 51.
      const either =
        its.length === 2 && its[1] === "one" && smallOf(its[0]) >= 20;
      if (value >= SMALLEST && (loose || !(manner || either)))
        found.push({
          value,
          words: its.join(" ").replaceAll(" - ", "-"),
        });
    }
  }
  return found;
}
