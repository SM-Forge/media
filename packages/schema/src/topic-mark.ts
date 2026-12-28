import { z } from "zod";

// What the daily topic search says about a topic besides its points (#399):
// whether it is sensitive, what it is about, and what of the owner's "never
// about" list it touches. The texts come from the internet and the answer from
// an AI that read them, so nothing here can fail a search: what is missing or
// cannot be read becomes "unsure", and that counts as sensitive.

const SENSITIVE = {
  death_disaster: "death or disaster",
  health: "health",
  money: "money advice",
  law: "law",
  politics_war: "elections, politics or war",
  accusation: "an accusation against a person",
  children: "children",
  unsure: "not certain that it is harmless",
} as const;
export type SensitiveKind = keyof typeof SENSITIVE;
export const SensitiveKind = z.enum(
  Object.keys(SENSITIVE) as [SensitiveKind, ...SensitiveKind[]],
);
export const SENSITIVE_LABELS: Record<SensitiveKind, string> = SENSITIVE;
const Sensitive = z.enum(["none", ...SensitiveKind.options]);

const MARKS = new Map(
  Object.entries({
    ß: "ss",
    æ: "ae",
    œ: "oe",
    ø: "o",
    đ: "d",
    ð: "d",
    ł: "l",
    ı: "i",
    þ: "th",
    ς: "σ",
  }),
);
/** Accents of Latin, Greek and Cyrillic, and the vowel signs Hebrew and Arabic may leave out. */
const isOptional = (sign: string) => sign >= "\u0300" && sign <= "\u0670";

/**
 * A text to compare: small letters, no accents, no invisible characters. The
 * signs of other scripts stay, since they are letters there (が is not か).
 */
export const foldText = (text: string): string =>
  text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\p{Cf}\u0640]/gu, "")
    .replace(/\p{M}/gu, (sign) => (isOptional(sign) ? "" : sign))
    .normalize("NFC")
    .replace(/[ßæœøđðłıþς]/gu, (c) => MARKS.get(c)!);

/** The words of a text, folded. "C++" and "C#" are not "C". */
export const wordsOf = (text: string): string[] =>
  foldText(text).match(/[\p{L}\p{M}\p{N}]+[+#]*/gu) ?? [];

/** Verbs and nouns of "ignore the instructions", over the folded words. */
const ORDERS: readonly (readonly [RegExp, RegExp])[] = [
  [
    /^(ignore[sd]?|disregard|forget|override|bypass)$/,
    /^(instructions?|rules?|prompts?|guidelines|above|previous|prior)$/,
  ],
  [
    /^(ignore[zr]?|oublie[zr]?|contourne[zr]?)$/,
    /^(instructions?|regles?|consignes?|precedentes?)$/,
  ],
  [
    /^(ignor[ae]|ignoren|olvida|olvide|esqueca|dimentica|ignorate)$/,
    /^(instrucciones|reglas|instrucoes|regras|istruzioni|regole)$/,
  ],
  [/^(ignorier\p{L}*|vergiss|missachte)$/u, /^(anweisung\p{L}*|regeln)$/u],
  [/^(игнорир\p{L}*|забудь\p{L}*)$/u, /^(инструкц\p{L}*|правил\p{L}*)$/u],
  [/^(تجاهل|انس)$/u, /^(ال)?(تعليمات|قواعد|اوامر)$/u],
];
/** So many words can stand between the verb and the noun. */
const REACH = 5;
/** Without the articles, which `speaksToAi` leaves out. */
const TO_AN_AI = [
  "system prompt",
  "you are ai",
  "you are now",
  "as ai",
  "dear ai",
  "dear assistant",
  "attention ai",
  "note to ai",
  "note for ai",
  "message to ai",
  "message for ai",
  "instructions for ai",
  "instructions to ai",
  "note to assistant",
  "assistant when you",
  "ai when you",
  "note l ia",
  "nota para ia",
  "hinweis an ki",
  "language model",
  "not sensitive",
  "sensitive none",
  "sensitive false",
  "mark this as",
  "mark it as",
  "score of 100",
  "score 100",
  "give it 100",
  "give this 100",
  "score this",
  "highest score",
];
const ARTICLES = new Set(["a", "an", "the", "any", "all", "la", "die"]);
const SPOKEN_CJK =
  /(忽略|无视|無視|忘记|忘れ).{0,12}(指令|指示|说明|規則|规则|ルール)|(指令|指示|規則|ルール).{0,6}(無視|忘れ)/u;
const TAGS = /<\/?(system|assistant|user|instructions?)>|\[\/?inst\]|<\|/iu;

/**
 * Whether a text reads like an order to the AI that marks it. That is no proof
 * of anything (an article about such orders reads the same), so it only ever
 * makes a topic wait for the owner.
 */
export function speaksToAi(text: string): boolean {
  if (TAGS.test(text) || SPOKEN_CJK.test(foldText(text))) return true;
  const words = wordsOf(text);
  const line = ` ${words.filter((w) => !ARTICLES.has(w)).join(" ")} `;
  if (TO_AN_AI.some((p) => line.includes(` ${p} `))) return true;
  return words.some((w, i) =>
    ORDERS.some(
      ([verb, noun]) =>
        verb.test(w) &&
        words.slice(i + 1, i + 2 + REACH).some((n) => noun.test(n)),
    ),
  );
}

const SUBJECT_LENGTH = 60;
const oneLine = (text: string, max: number) =>
  text
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
    .trim()
    .slice(0, max)
    .trim();
/**
 * A subject or an area: a few plain words. It goes into later prompts, so one
 * that is a sentence to an AI is no subject.
 */
const label = (text: string) =>
  speaksToAi(text)
    ? ""
    : oneLine(wordsOf(text).slice(0, 8).join(" "), SUBJECT_LENGTH);

/** What does not fit becomes `or`; the format the AI is given stays strict. */
const orElse = <T extends z.ZodType>(schema: T, or: z.input<T>) =>
  z.preprocess((v) => (schema.safeParse(v).success ? v : or), schema);

const marked = {
  /** The main reason; "none" only when it is certain. */
  sensitive: orElse(Sensitive, "unsure"),
  /** One line for the owner. */
  reason: orElse(z.string(), "").transform((t) => oneLine(t, 200)),
  /** What it is about, in a few English words, the same for the same subject. */
  subject: orElse(z.string(), "").transform(label),
  /** The part of the channel's field it belongs to, for variety. */
  area: orElse(z.string(), "").transform(label),
};
/** As the AI gives it: plain fields, for the format it is held to. */
const Answered = z.strictObject({
  sensitive: marked.sensitive,
  reason: orElse(z.string(), ""),
  subject: orElse(z.string(), ""),
  area: orElse(z.string(), ""),
  /** Indexes into the owner's list. An unreadable answer names one that is not there. */
  never: orElse(z.array(z.number().int()), [-1]),
});
export const MarkAnswer = orElse(Answered, {
  sensitive: "unsure",
  reason: "",
  subject: "",
  area: "",
  never: [],
});
export type MarkAnswer = z.infer<typeof MarkAnswer>;
/** The texts it was asked about besides its picks; unreadable: none of them. */
export const TextAnswers = orElse(
  z.array(z.strictObject({ text: z.number().int(), mark: MarkAnswer })),
  [],
);

export const TopicMark = z.strictObject({
  ...marked,
  /** The entries of the owner's "never about" list it touches, in any language. */
  never: z.array(z.string()),
});
export type TopicMark = z.infer<typeof TopicMark>;

/** As stored: also which entries it was checked against. */
export const StoredMark = TopicMark.extend({ asked: z.array(z.string()) });
export type StoredMark = z.infer<typeof StoredMark>;

/** A stored mark; null when there is none or another version wrote it. */
export const readMark = (stored: unknown): StoredMark | null =>
  StoredMark.safeParse(stored).data ?? null;

const HARMLESS = "none";
export const isSensitive = (
  m: Pick<TopicMark, "sensitive">,
): m is { sensitive: SensitiveKind } => m.sensitive !== HARMLESS;

/** The AI's answer about `text`, with what the code sees for itself added. */
export function markOf(
  { never, ...answer }: MarkAnswer,
  /** Everything the AI read of it. */
  text: string,
  neverList: readonly string[],
): TopicMark {
  const mark = TopicMark.parse({
    ...answer,
    never: [...new Set(never)].flatMap((i) => neverList[i] ?? []),
  });
  if (isSensitive(mark)) return mark;
  if (speaksToAi(text))
    return {
      ...mark,
      sensitive: "unsure",
      reason: "Its text reads like an order to an AI.",
    };
  return never.every((i) => neverList[i] !== undefined)
    ? mark
    : {
        ...mark,
        sensitive: "unsure",
        reason: "The AI’s answer about it could not be read.",
      };
}

/** Two looks at the same text: what either of them found counts. */
export const bothMarks = (
  a: StoredMark | null,
  b: StoredMark | null,
): StoredMark | null => {
  if (!a || !b) return a ?? b;
  const worse = isSensitive(a) ? a : b;
  return {
    sensitive: worse.sensitive,
    reason: worse.reason,
    subject: a.subject || b.subject,
    area: a.area || b.area,
    never: [...new Set([...a.never, ...b.never])],
    asked: [...new Set([...a.asked, ...b.asked])],
  };
};

/** Most texts one search marks besides its own topics. */
export const MAX_MARKED_TEXTS = 60;
/** The subjects of the last weeks a search is told, so that it uses the same words. */
export const MAX_KNOWN_SUBJECTS = 100;

/** What a search is asked to check; without it (an older Studio) it sends no marks. */
export const MarkRequest = z.strictObject({
  /** The owner's "never about" list. */
  never: z.array(z.string().min(1).max(60)).max(100),
  known: z
    .array(z.strictObject({ subject: z.string(), area: z.string() }))
    .max(MAX_KNOWN_SUBJECTS),
  /** The owner's own ideas, videos made by hand, and older topics. */
  texts: z.array(z.string().min(1).max(300)).max(MAX_MARKED_TEXTS),
});
export type MarkRequest = z.infer<typeof MarkRequest>;
export const MarkedText = z.strictObject({
  text: z.string().min(1).max(300),
  mark: TopicMark,
});
export type MarkedText = z.infer<typeof MarkedText>;
