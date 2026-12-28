import { z } from "zod";

/** What the log can be narrowed to, and which sign a line gets. */
export type DecisionSort =
  /** The owner did it. */
  | "you"
  | "pick"
  | "made"
  | "post"
  | "tell"
  /** It held back, or a guardrail did. */
  | "guard";

/** What it did, and why, in plain words. */
export interface DecisionWords {
  text: string;
  why: string;
}

export interface KindOfDecision<D> {
  sort: DecisionSort;
  /** Stored for good: a field is never removed or renamed, and a new one is optional. */
  details: z.ZodType<D>;
  /** `when` writes a time on the clock of the channel. */
  say: (details: D, when: (iso: string) => string) => DecisionWords;
}

export const kind = <D>(
  sort: DecisionSort,
  details: z.ZodType<D>,
  say: KindOfDecision<D>["say"],
): KindOfDecision<D> => ({ sort, details, say });

/** Of a topic or a video, as it was then; too long never stops a decision. */
export const Title = z.string().transform((t) => t.slice(0, 300));
export const Count = z.number().int().min(0);
export const Time = z.iso.datetime();
export const Nothing = z.strictObject({});

export const plural = (n: number, word: string) =>
  `${n} ${word}${n === 1 ? "" : "s"}`;
