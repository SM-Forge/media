// V12-21: the directed voice speaks a number written in digits flatter. The
// same sentence came out flat in 6 of 14 takes with "45", in none of 14 with
// "forty-five". Only the engine reads these words; captions keep the digits.

const ONES =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const TENS = "- - twenty thirty forty fifty sixty seventy eighty ninety".split(
  " ",
);
const SCALES = [
  [1_000_000_000, "billion"],
  [1_000_000, "million"],
  [1000, "thousand"],
  [100, "hundred"],
] as const;

/** A whole number under a thousand billion, in English words. */
export function numberWords(n: number): string {
  if (n < 20) return ONES[n]!;
  if (n < 100) {
    const one = n % 10;
    const ten = TENS[Math.floor(n / 10)]!;
    return one === 0 ? ten : `${ten}-${ONES[one]!}`;
  }
  const [size, name] = SCALES.find(([s]) => n >= s)!;
  const rest = n % size;
  const head = `${numberWords(Math.floor(n / size))} ${name}`;
  return rest === 0 ? head : `${head} ${numberWords(rest)}`;
}

const IRREGULAR: Record<string, string> = {
  one: "first",
  two: "second",
  three: "third",
  five: "fifth",
  eight: "eighth",
  nine: "ninth",
  twelve: "twelfth",
};

/** "twenty-one" → "twenty-first" */
function ordinal(words: string): string {
  const cut = Math.max(words.lastIndexOf(" "), words.lastIndexOf("-")) + 1;
  const last = words.slice(cut);
  const regular = last.endsWith("y") ? `${last.slice(0, -1)}ieth` : `${last}th`;
  return words.slice(0, cut) + (IRREGULAR[last] ?? regular);
}

const NUMBER =
  /(?<![\w.,$€£#/:+-])(\d{1,3}(?:,\d{3}){1,3}|\d{1,12})(?:\.(\d))?(%|st|nd|rd|th)?(?![\w/:%-]|[.,]\d)/g;

/**
 * The text with its plain numbers in words. A number that may be read in
 * another way stays as it is: a year (four digits), money, a version, a
 * range, a time.
 */
export function spokenNumbers(text: string): string {
  return text.replace(
    NUMBER,
    (all: string, whole: string, tenth?: string, end?: string) => {
      if (/^\d{4}$/.test(whole) || /^0\d/.test(whole)) return all;
      const said = numberWords(Number(whole.replaceAll(",", "")));
      if (tenth !== undefined)
        return `${said} point ${ONES[Number(tenth)]!}${end === "%" ? " percent" : (end ?? "")}`;
      if (end === "%") return `${said} percent`;
      return end ? ordinal(said) : said;
    },
  );
}
