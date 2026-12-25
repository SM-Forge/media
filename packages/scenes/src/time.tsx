import { cueWord, findCue, spokenWords, type CaptionWord } from "@media/schema";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import {
  Easing,
  interpolate,
  random,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";

// V12-25: a scene's clock, in seconds from its start, and the words spoken
// while it is on screen: what is in a scene lands on a word, not on a guess.

interface SceneTime {
  /** A steady seed: the same scene always moves the same way. */
  seed: string;
  /** Seconds on screen; null when the scene is shown alone. */
  duration: number | null;
  words: readonly CaptionWord[];
  startMs: number;
}

const SceneTimeContext = createContext<SceneTime>({
  seed: "scene",
  duration: null,
  words: [],
  startMs: 0,
});

export function SceneTimeProvider({
  id,
  startMs,
  endMs,
  words,
  children,
}: {
  id: string;
  startMs: number;
  endMs: number;
  words: readonly CaptionWord[];
  children: ReactNode;
}) {
  const time = useMemo(
    () => ({ seed: id, duration: (endMs - startMs) / 1000, words, startMs }),
    [id, startMs, endMs, words],
  );
  return (
    <SceneTimeContext.Provider value={time}>
      {children}
    </SceneTimeContext.Provider>
  );
}

/** Seconds since the scene started. */
export function useT(): number {
  const { fps } = useVideoConfig();
  return useCurrentFrame() / fps;
}

/** How long the scene is on screen, in seconds. */
export function useDuration(): number {
  const { fps, durationInFrames } = useVideoConfig();
  return useContext(SceneTimeContext).duration ?? durationInFrames / fps;
}

/** When the scene starts, in ms on the take's clock. */
export const useStartMs = (): number => useContext(SceneTimeContext).startMs;

export const useSeed = (): string => useContext(SceneTimeContext).seed;

/** What lands on a word is there just before it is heard. */
const LEAD_S = 0.04;

/** When the cue is spoken, in seconds from `startMs`; null when it is not spoken there. */
export function cueTime(
  words: readonly CaptionWord[],
  cue: string,
  startMs: number,
  endMs: number,
): number | null {
  const spoken = (list: readonly CaptionWord[]) => {
    const i = findCue(
      list.map((w) => w.text),
      cue,
    );
    return i < 0 ? null : list[i]!;
  };
  const during = spoken(
    words.filter((w) => w.endMs > startMs && w.startMs < endMs),
  );
  if (during) return Math.max(0, (during.startMs - startMs) / 1000 - LEAD_S);
  // The scene's bounds pushed it off its word: it was said just before.
  const before = spoken(
    words.filter((w) => w.endMs <= startMs && w.startMs > startMs - 2500),
  );
  return before ? 0 : null;
}

/** When each cue is spoken in this scene; `fallback(i)` for the ones that name no word. */
export function useCues(
  cues: readonly (string | null | undefined)[],
  fallback: (i: number) => number,
): number[] {
  const { words, startMs } = useContext(SceneTimeContext);
  const duration = useDuration();
  return cues.map((cue, i) => {
    const at = cue
      ? cueTime(words, cue, startMs, startMs + duration * 1000)
      : null;
    // Whatever the timings, it is on screen before the scene ends.
    return Math.min(at ?? fallback(i), Math.max(0, duration - 0.4));
  });
}

export const useCue = (
  cue: string | null | undefined,
  fallback: number,
): number => useCues([cue], () => fallback)[0]!;

/**
 * When each word of a line is spoken, in seconds: a quote or a message is
 * written as it is said (V12-26). A line the voice does not say is written
 * at a reader's pace from `from`.
 */
export function useSpoken(line: string, from = 0.2, step = 0.16): number[] {
  const { words, startMs } = useContext(SceneTimeContext);
  const duration = useDuration();
  return useMemo(
    () => spokenTimes(spokenWords(line), words, startMs, duration, from, step),
    [line, words, startMs, duration, from, step],
  );
}

export function spokenTimes(
  line: readonly string[],
  words: readonly CaptionWord[],
  startMs: number,
  duration: number,
  from = 0.2,
  step = 0.16,
): number[] {
  const during = words.filter(
    (w) => w.endMs > startMs && w.startMs < startMs + duration * 1000,
  );
  let next = 0;
  const heard = line.map((word) => {
    const i = during.findIndex(
      (w, k) => k >= next && cueWord(w.text) === cueWord(word),
    );
    // Further than a few words ahead, it is the same word of another phrase.
    if (i < 0 || (next > 0 && i > next + 3)) return null;
    next = i + 1;
    return Math.max(0, (during[i]!.startMs - startMs) / 1000 - LEAD_S);
  });
  const said = heard.filter((at) => at !== null).length * 2 >= line.length;
  // Everything can be read before the scene ends.
  const pace = Math.min(
    step,
    Math.max(0, duration - from - 0.9) / Math.max(1, line.length),
  );
  let last = Math.min(from, duration / 4);
  return heard.map((at, i) => {
    last = said ? (at ?? (i === 0 ? 0 : last + 0.12)) : from + i * pace;
    return Math.min(last, Math.max(0, duration - 0.4));
  });
}

/** 0 → 1 from `at`, over `d` seconds. */
export const ease = (
  t: number,
  at: number,
  d = 0.35,
  easing = Easing.out(Easing.cubic),
): number =>
  interpolate(t, [at, at + d], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing,
  });
/** Goes a little too far and comes back. */
export const back = (t: number, at: number, d = 0.38): number =>
  ease(t, at, d, Easing.out(Easing.back(1.9)));
export const inOut = (t: number, at: number, d = 0.5): number =>
  ease(t, at, d, Easing.inOut(Easing.cubic));
export const lerp = (a: number, b: number, p: number): number =>
  a + (b - a) * p;
export const clamp = (v: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, v));

/** A shake that dies out after `at`, as a CSS transform. */
export function shake(t: number, at: number, amp = 16, d = 0.4): string {
  if (t < at || t > at + d) return "translate(0px, 0px)";
  const p = 1 - (t - at) / d;
  const f = Math.round(t * 30);
  const by = (axis: string) => (random(`${axis}${f}`) - 0.5) * 2 * amp * p;
  return `translate(${by("x")}px, ${by("y")}px)`;
}
