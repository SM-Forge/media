import { foldText, wordsOf } from "@media/schema";
import { remember } from "./remember.js";

// Whether a text says a word or a phrase, in any script: whole words, so that
// "art" is not in "start" (#399). Capitals and accents don't count.

/** Written without spaces: a word can start and end anywhere. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
/** A run of katakana is one word: アート (art) is not in スタート (start). */
const KATAKANA = /[\p{Script=Katakana}ー]/u;
const HANGUL = /\p{Script=Hangul}/u;
/** Written onto the next word: "the", "and", "in", "for", "of". */
const ARABIC_PREFIX = /^[وف]?(?:[بلك]?(?:ال)?|لل)$/u;
const HEBREW = /\p{Script=Hebrew}/u;
const HEBREW_PREFIX = /^ו?[הבלמשכ]?$/u;

const phraseOf = remember((phrase) => wordsOf(phrase).join(" "));
const lineOf = (text: string) => ` ${wordsOf(text).join(" ")} `;

/** Whether two neighbours belong to one word. */
const joined = (a: string, b: string) => {
  if (a === " " || b === " ") return false;
  if (KATAKANA.test(a) || KATAKANA.test(b))
    return KATAKANA.test(a) && KATAKANA.test(b);
  return !UNSPACED.test(a) && !UNSPACED.test(b);
};

function startsHere(line: string, at: number, first: string): boolean {
  if (!joined(line[at - 1]!, first)) return true;
  const before = line.slice(line.lastIndexOf(" ", at - 1) + 1, at);
  return HEBREW.test(first)
    ? HEBREW_PREFIX.test(before)
    : ARABIC_PREFIX.test(before);
}

/** The Korean particles are written onto the end of a word. */
const endsHere = (last: string, next: string, long: boolean) =>
  !joined(last, next) || (long && HANGUL.test(last) && HANGUL.test(next));

/** A text to look words up in, made once. */
export type Said = (phrase: string, beginning?: boolean) => boolean;

/** `beginning`: the phrase may also be the beginning of a longer word. */
export function saidIn(text: string): Said {
  const line = lineOf(text);
  return (phrase, beginning = false) => {
    const words = phraseOf(phrase);
    // Nothing but signs, such as an emoji.
    if (!words) {
      const sign = foldText(phrase).trim();
      return sign !== "" && foldText(text).includes(sign);
    }
    for (
      let at = line.indexOf(words);
      at >= 0;
      at = line.indexOf(words, at + 1)
    ) {
      const end = at + words.length;
      if (
        startsHere(line, at, words[0]!) &&
        (beginning || endsHere(words.at(-1)!, line[end]!, words.length > 1))
      )
        return true;
    }
    return false;
  };
}
