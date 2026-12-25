// V12-25: what is on screen lands on a spoken word. A cue is the exact word
// (or words) of the script, with `#2` for its second time in the scene:
// "burst", "35 miles", "the #2". The storyboard is planned before the voice
// exists (ADR-M10), so a cue names a word and the take says when it is.

/** A word as cues compare it: lower case, without the punctuation around it. */
export function cueWord(word: string): string {
  return word
    .normalize("NFC")
    .replace(/[’‘]/g, "'")
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

export const spokenWords = (text: string): string[] =>
  text.split(/\s+/).filter(Boolean);

/** Where the cue starts among `words`, or -1. */
export function findCue(words: readonly string[], cue: string): number {
  const nth = /\s*#(\d+)\s*$/.exec(cue);
  const wanted = spokenWords(nth ? cue.slice(0, nth.index) : cue)
    .map(cueWord)
    .filter(Boolean);
  if (wanted.length === 0) return -1;
  const said = words.map(cueWord);
  let left = nth ? Math.max(1, Number(nth[1])) : 1;
  for (let i = 0; i + wanted.length <= said.length; i += 1)
    if (wanted.every((w, k) => said[i + k] === w) && --left === 0) return i;
  return -1;
}

/** Whether a scene's props set `key` to something, however deep. */
export function propsHave(props: unknown, key: string): boolean {
  if (Array.isArray(props)) return props.some((p) => propsHave(p, key));
  if (typeof props !== "object" || props === null) return false;
  return Object.entries(props).some(
    ([k, v]) => (k === key && v !== null) || propsHave(v, key),
  );
}

/** The research visuals a plan's scenes show, by asset id, each once. */
export const visualsShown = (
  scenes: readonly { props?: unknown }[],
): string[] => [...new Set(scenes.flatMap((s) => shownBy(s.props)))];

/** Every string under the key `key` in a scene's props, however deep. */
export function propsNamed(props: unknown, key: string): string[] {
  if (Array.isArray(props)) return props.flatMap((p) => propsNamed(p, key));
  if (typeof props !== "object" || props === null) return [];
  return Object.entries(props).flatMap(([k, v]) =>
    k === key && typeof v === "string" ? [v] : propsNamed(v, key),
  );
}

/** The keys of a scene's props that hold the word something waits for. */
export const CUE_KEYS = ["on", "leaves", "arrives"] as const;
export const cuesOf = (props: unknown): string[] =>
  CUE_KEYS.flatMap((key) => propsNamed(props, key));

/** The keys of a scene's props that name a visual: `backdrop` is one behind the words. */
export const VISUAL_KEYS = ["visual", "backdrop"] as const;
export const shownBy = (props: unknown): string[] =>
  VISUAL_KEYS.flatMap((key) => propsNamed(props, key));
