import type { CaptionWord } from "@media/schema";

/** About when each word is spoken, before the voice exists: longer words take longer. */
export function guessedWords(
  words: readonly string[],
  durationMs: number,
): CaptionWord[] {
  const weight = (w: string) => w.length + 2;
  const all = words.reduce((sum, w) => sum + weight(w), 0);
  let spoken = 0;
  return words.map((text) => {
    const startMs = Math.round((spoken / all) * durationMs);
    spoken += weight(text);
    return {
      text,
      startMs,
      endMs: Math.round((spoken / all) * durationMs),
      highlight: false,
    };
  });
}
