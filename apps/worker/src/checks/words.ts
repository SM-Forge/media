import type { CaptionWord, FilmFinding, Language } from "@media/schema";
import { numberWords } from "../audio/numbers.js";

// V12-46: what whisper.cpp hears in the finished film against the script. It
// mishears a word now and then ("lawn", "long"), so one word that sounds
// alike is never a finding.

/** A word as it is compared, and the word of the film it belongs to. */
interface Token {
  text: string;
  word: number;
}

/** Lost words are worth a finding from this many letters on. */
const LETTERS = 5;
/** Under this, what is heard is something else, not another spelling. */
const ALIKE = 0.6;
/** Words nobody wrote: from this many on, someone else is heard. */
const EXTRA_WORDS = 3;

const letters = (s: string) =>
  s.toLocaleLowerCase().replaceAll(/[^\p{L}\p{N}]/gu, "");

/** "$85" is said "85 dollars", and "3%" "3 percent". */
const symbols = (s: string) =>
  s.replace(/\$([\d.,]*\d)/, "$1 dollars").replaceAll("%", " percent");

const tokens = (words: readonly { text: string }[]): Token[] =>
  words.flatMap(({ text }, word) =>
    symbols(text)
      .split(/[\s\-–—]+/)
      .map((part) => ({ text: letters(part), word }))
      .filter((t) => t.text !== ""),
  );

/** The length of the longest run of items both have in order, for every pair of starts. */
function shared<T>(a: readonly T[], b: readonly T[]): number[][] {
  const table = Array.from({ length: a.length + 1 }, () =>
    Array.from({ length: b.length + 1 }, () => 0),
  );
  for (let i = a.length - 1; i >= 0; i -= 1)
    for (let j = b.length - 1; j >= 0; j -= 1)
      table[i]![j] =
        a[i] === b[j]
          ? table[i + 1]![j + 1]! + 1
          : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  return table;
}

/** From 0 to 1: how much of their letters two texts share, in order. */
function alike(a: string, b: string): number {
  if (a === "" || b === "") return 0;
  return (2 * shared([...a], [...b])[0]![0]!) / (a.length + b.length);
}

/** Where the two differ: the words said there, and the words heard instead. */
function differences(said: readonly Token[], heard: readonly Token[]) {
  const [a, b] = [said.map((t) => t.text), heard.map((t) => t.text)];
  const table = shared(a, b);
  const found: { from: number; said: Token[]; heard: Token[] }[] = [];
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    const [from, start] = [i, j];
    while (
      (i < a.length || j < b.length) &&
      !(i < a.length && j < b.length && a[i] === b[j])
    )
      if (
        j >= b.length ||
        (i < a.length && table[i + 1]![j]! >= table[i]![j + 1]!)
      )
        i += 1;
      else j += 1;
    if (i > from || j > start)
      found.push({
        from,
        said: said.slice(from, i),
        heard: heard.slice(start, j),
      });
    while (i < a.length && j < b.length && a[i] === b[j]) {
      i += 1;
      j += 1;
    }
  }
  return found;
}

/** How a number written in figures may be said: "1977" is also "nineteen seventy-seven". */
function readings(figures: string): string[] {
  const n = Number(figures);
  const ways = [numberWords(n)];
  if (/^\d{4}$/.test(figures))
    ways.push(`${numberWords(Math.floor(n / 100))} ${numberWords(n % 100)}`);
  return ways.map(letters);
}

/** Every way the words may be spelled, as one run of letters. */
function spellings(words: readonly Token[], language: Language): string[] {
  let all = [""];
  for (const { text } of words) {
    const ways =
      language === "en" && /^\d{1,12}$/.test(text)
        ? [text, ...readings(text)]
        : [text];
    // A long run of figures has too many ways; the first ones are enough.
    all = all.flatMap((s) => ways.map((w) => s + w)).slice(0, 32);
  }
  return all;
}

function sameSound(
  said: readonly Token[],
  heard: readonly Token[],
  language: Language,
): boolean {
  const others = spellings(heard, language);
  return spellings(said, language).some((s) =>
    others.some((o) => alike(s, o) >= ALIKE),
  );
}

const quoted = (words: readonly string[]) => {
  const text = words.join(" ");
  return `“${text.length > 90 ? `${text.slice(0, 89).trimEnd()}…` : text}”`;
};

/** The words of the script that are not heard in the film, and what is heard that nobody wrote. */
export function wordFindings(
  script: readonly CaptionWord[],
  heard: readonly { text: string }[],
  language: Language,
): FilmFinding[] {
  const said = tokens(script);
  const wordsOf = (list: readonly Token[], from: readonly { text: string }[]) =>
    [...new Set(list.map((t) => t.word))].map((i) => from[i]!.text);
  return differences(said, tokens(heard)).flatMap((d) => {
    const near = said[Math.min(d.from, said.length - 1)];
    const atMs = near ? script[near.word]!.startMs : 0;
    const missing = quoted(wordsOf(d.said, script));
    const instead = quoted(wordsOf(d.heard, heard));
    const lost = d.said.reduce((n, t) => n + t.text.length, 0);
    if (d.said.length === 0)
      return d.heard.length >= EXTRA_WORDS
        ? [
            {
              check: "words",
              atMs,
              what: `${instead} is heard, and is not in the script.`,
            },
          ]
        : [];
    if (lost < LETTERS) return [];
    if (d.heard.length === 0)
      return [
        {
          check: "words",
          atMs,
          what: `${missing} cannot be heard.`,
          redo: "voice",
        },
      ];
    if (d.said.length < 2 && d.heard.length < EXTRA_WORDS) return [];
    return sameSound(d.said, d.heard, language)
      ? []
      : [{ check: "words", atMs, what: `${missing} sounds like ${instead}.` }];
  });
}
