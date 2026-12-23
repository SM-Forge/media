import type { MouthCue, MouthShape } from "@media/schema";

/** The mouth shape at `ms`: the cue that covers it, else at rest (X). Cues are sorted. */
export function mouthAt(cues: readonly MouthCue[], ms: number): MouthShape {
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cue = cues[mid]!;
    if (ms < cue.startMs) hi = mid - 1;
    else if (ms >= cue.endMs) lo = mid + 1;
    else return cue.shape;
  }
  return "X";
}

/** Letter → mouth shape, roughly as Rhubarb maps phonemes (Preston Blair). */
function shapeOf(letter: string): MouthShape {
  if ("a".includes(letter)) return "D";
  if ("eiy".includes(letter)) return "C";
  if ("o".includes(letter)) return "E";
  if ("uw".includes(letter)) return "F";
  if ("mbp".includes(letter)) return "A";
  if ("fv".includes(letter)) return "G";
  if ("l".includes(letter)) return "H";
  return "B";
}

/** A mouth shape lasts at least this long; shorter ones would flicker. */
const MIN_SHAPE_MS = 80;

/**
 * Mouth cues guessed from word timings, for takes without lip-sync data
 * (before V11-02b): each word's letters become shapes, spread over the word.
 * Between words the mouth is at rest.
 */
export function cuesFromWords(
  words: readonly { text: string; startMs: number; endMs: number }[],
): MouthCue[] {
  const cues: MouthCue[] = [];
  for (const w of words) {
    const duration = w.endMs - w.startMs;
    const letters = w.text
      .normalize("NFD")
      .toLowerCase()
      .replace(/[^a-z]/g, "");
    if (duration <= 0 || letters.length === 0) continue;
    const shapes: MouthShape[] = [];
    for (const l of letters) {
      const s = shapeOf(l);
      if (shapes.at(-1) !== s) shapes.push(s);
    }
    const n = Math.min(
      shapes.length,
      Math.max(1, Math.floor(duration / MIN_SHAPE_MS)),
    );
    for (let i = 0; i < n; i++) {
      const startMs = w.startMs + Math.round((duration * i) / n);
      const endMs = w.startMs + Math.round((duration * (i + 1)) / n);
      const shape = shapes[Math.floor((i * shapes.length) / n)]!;
      // n ≤ duration / MIN_SHAPE_MS (or 1), so every cue lasts at least 1 ms.
      cues.push({ startMs, endMs, shape });
    }
  }
  return cues.sort((a, b) => a.startMs - b.startMs);
}
