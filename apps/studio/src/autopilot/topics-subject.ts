import { wordsOf } from "@media/schema";
import { remember } from "./remember.js";

// Whether two topics are about the same subject (#399). First the AI's short
// English subject, which is the same for one subject in any language; then the
// words of the titles, for what has no subject yet or was given another one.

/** Words that say nothing about the subject, in the languages titles come in most. */
const EMPTY_WORDS = new Set(
  (
    "a an and are as at be by can do does for from has have how in into is it its of on or that the their this to was were what when where which who why will with you your " +
    "au aux avec ce ces cette comment dans de des du elle en est et il la le les leur mais ne ont ou par pas plus pour pourquoi que qui quoi sa se ses son sont sur un une vos votre " +
    "como con cual del el es esta este lo los las mas para por porque que se sin su sus una uno y " +
    "auf aus das dem den der des die ein eine einem einen einer es fur im ist mit nicht sich sie sind und von warum was wie zu zum zur " +
    "al che chi come cosa dei della delle di e gli i nel non per perche piu sono " +
    "com da das do dos na nas no nos o os um uma " +
    "al в и из к как на не о от по почему с у что это"
  ).split(" "),
);
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

/** "Volcanoes" and "volcano" are one word. Only a guess, and the same for both sides. */
const stem = (word: string) =>
  word.length > 3 && !/(?:ss|us|is)$/.test(word)
    ? word.replace(/(?:(?<=[ox]|ch|sh)es|s)$/, "")
    : word;
/** Without spaces there are no words: every two neighbouring signs. */
const pairs = (word: string) => {
  const signs = [...word];
  return signs.length < 3
    ? [word]
    : signs.slice(1).map((sign, i) => signs[i]! + sign);
};

const wordsIn = (text: string): ReadonlySet<string> =>
  new Set(
    wordsOf(text)
      .filter((w) => !EMPTY_WORDS.has(w))
      .flatMap((w) => (UNSPACED.test(w) ? pairs(w) : [stem(w)])),
  );
/** The same few titles are compared for every hour of a week. */
export const keyWords = remember(wordsIn);

const overlap = (a: ReadonlySet<string>, b: ReadonlySet<string>) => {
  const shared = [...a].filter((w) => b.has(w)).length;
  return {
    shared,
    ofShorter: shared / Math.min(a.size, b.size),
    ofBoth: shared / (a.size + b.size - shared),
  };
};

/** "QR code" and "QR code repair" are one subject; "coffee" and "coffee roasting" are two. */
const sameLabel = (a: ReadonlySet<string>, b: ReadonlySet<string>) => {
  if (a.size === 0 || b.size === 0) return false;
  const { shared, ofShorter, ofBoth } = overlap(a, b);
  return ofBoth >= 0.6 || (shared >= 2 && ofShorter === 1);
};
/** Three words in common, and most of the shorter title. */
const sameTitle = (a: ReadonlySet<string>, b: ReadonlySet<string>) => {
  if (a.size === 0 || b.size === 0) return false;
  const { shared, ofShorter } = overlap(a, b);
  return shared >= 3 && ofShorter >= 0.75;
};
/** Every word of a subject of two or more is in the title. */
const labelInTitle = (label: ReadonlySet<string>, title: ReadonlySet<string>) =>
  label.size >= 2 && [...label].every((w) => title.has(w));

export interface About {
  title: string;
  /** The AI's; empty: it gave none. */
  subject: string;
}

export function sameSubject(a: About, b: About): boolean {
  const [la, lb] = [keyWords(a.subject), keyWords(b.subject)];
  const [ta, tb] = [keyWords(a.title), keyWords(b.title)];
  return (
    sameLabel(la, lb) ||
    sameTitle(ta, tb) ||
    labelInTitle(la, tb) ||
    labelInTitle(lb, ta)
  );
}

/** Two areas are the same when their words are. */
export const areaKey = (area: string): string =>
  [...keyWords(area)].sort((a, b) => (a < b ? -1 : 1)).join(" ");
