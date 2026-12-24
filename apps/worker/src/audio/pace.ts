import type { Exec } from "@media/agents";
import type { CaptionWord, Pace } from "@media/schema";
import type { Silence } from "./measure.js";
import { TAKE_FORMAT } from "./polish.js";
import { runTool } from "./tools.js";

/**
 * V1-29a: the owner found the first takes "too boring" (#42). English ran at
 * 145–178 words per minute, against the 195–230 measured on the owner's
 * references; every sentence ended on the same ≈ 350 ms gap.
 */

/** Kokoro stays natural between these speeds; past them the voice warps. */
export const MIN_SPEED = 0.8;
export const MAX_SPEED = 1.5;

/** A take's speaking rate: its words over its whole length. */
export function wordsPerMinute(words: number, durationMs: number): number {
  return (words * 60_000) / durationMs;
}

export interface SpokenTake {
  words: number;
  durationMs: number;
  /** The silences in the take: the polish chain caps them, so speed barely changes them. */
  pauseMs: number;
  /** What the beats will add after the fit. */
  beatMs: number;
}

/**
 * The speed that brings a take spoken at `speed` to the middle of `pace`,
 * counting the beats still to come; `undefined` when it is already inside.
 * Only the speech scales with the speed: the pauses, cut by the polish
 * chain, and the beats do not. `aim: "edge"` stops at the nearest end of the
 * pace, for a voice whose own rhythm should change as little as possible.
 */
export function fitSpeed(
  speed: number,
  take: SpokenTake,
  pace: Pace,
  {
    aim = "middle",
    min = MIN_SPEED,
    max = MAX_SPEED,
  }: { aim?: "middle" | "edge"; min?: number; max?: number } = {},
): number | undefined {
  const wpm = wordsPerMinute(take.words, take.durationMs + take.beatMs);
  if (wpm >= pace.minWpm && wpm <= pace.maxWpm) return undefined;
  const nearest = wpm < pace.minWpm ? pace.minWpm : pace.maxWpm;
  const targetWpm = aim === "edge" ? nearest : (pace.minWpm + pace.maxWpm) / 2;
  const targetMs = (take.words * 60_000) / targetWpm;
  const speechMs = take.durationMs - take.pauseMs;
  const targetSpeechMs = targetMs - take.pauseMs - take.beatMs;
  const next = targetSpeechMs > 0 ? (speed * speechMs) / targetSpeechMs : max;
  return Math.round(Math.min(max, Math.max(min, next)) * 100) / 100;
}

/**
 * A section change gets a beat: its pause is drawn out to this length
 * (measured at −40 dB), under the 400 ms that FR-VO-2 allows. Sentence ends
 * keep the polish chain's shorter gap.
 */
export const BEAT_MS = 360;
/**
 * What one beat adds, about: the polish chain leaves the pause it cuts to,
 * and ≈ 20 ms.
 */
export const beatAddMs = (pauseMs: number): number =>
  Math.max(0, BEAT_MS - 20 - pauseMs);
/** How far around the words of a section change a pause is looked for. */
const BEAT_SEARCH_MS = 150;

export interface BeatPoint {
  /** Where the silence goes, in the take before any insertion. */
  atMs: number;
  addMs: number;
}

/**
 * Where to draw out the pause before each section start (`beats`, word
 * indexes): the longest measured silence near the change, lengthened to
 * {@link BEAT_MS}. A change with no silence near it (the words run on) is
 * left alone, as cutting speech would be heard.
 */
export function beatPoints(
  words: readonly CaptionWord[],
  beats: readonly number[],
  silences: readonly Silence[],
  beatMs = BEAT_MS,
): BeatPoint[] {
  const points: BeatPoint[] = [];
  for (const i of beats) {
    const before = words[i - 1];
    const after = words[i];
    if (!before || !after) continue;
    const from = before.endMs - BEAT_SEARCH_MS;
    const to = after.startMs + BEAT_SEARCH_MS;
    const near = silences
      .filter((s) => s.endMs > from && s.startMs < to)
      .sort((a, b) => b.endMs - b.startMs - (a.endMs - a.startMs))[0];
    if (!near) continue;
    const addMs = beatMs - (near.endMs - near.startMs);
    if (addMs <= 0) continue;
    const atMs = Math.round((near.startMs + near.endMs) / 2);
    if (!points.some((p) => p.atMs === atMs)) points.push({ atMs, addMs });
  }
  return points.sort((a, b) => a.atMs - b.atMs);
}

/** The words after each inserted silence, moved by it. */
export function shiftWords(
  words: readonly CaptionWord[],
  points: readonly BeatPoint[],
): CaptionWord[] {
  return words.map((w) => {
    const shift = points
      .filter((p) => p.atMs <= w.startMs)
      .reduce((sum, p) => sum + p.addMs, 0);
    return shift === 0
      ? w
      : { ...w, startMs: w.startMs + shift, endMs: w.endMs + shift };
  });
}

/** The FFmpeg graph that cuts the take at each point and puts digital silence in. */
export function beatFilter(points: readonly BeatPoint[]): string {
  const parts: string[] = [];
  const labels: string[] = [];
  let from = 0;
  points.forEach((p, i) => {
    parts.push(
      `[0:a]atrim=start=${from / 1000}:end=${p.atMs / 1000},asetpts=PTS-STARTPTS[a${i}]`,
      `aevalsrc=0:channel_layout=mono:sample_rate=48000:duration=${p.addMs / 1000}[s${i}]`,
    );
    labels.push(`[a${i}]`, `[s${i}]`);
    from = p.atMs;
  });
  parts.push(
    `[0:a]atrim=start=${from / 1000},asetpts=PTS-STARTPTS[a${points.length}]`,
  );
  labels.push(`[a${points.length}]`);
  parts.push(`${labels.join("")}concat=n=${labels.length}:v=0:a=1[out]`);
  return parts.join(";");
}

const BEAT_TIMEOUT_MS = 2 * 60 * 1000;

/** Writes `output`: the take with the beats' silences in. */
export async function insertBeats(
  exec: Exec,
  cwd: string,
  input: string,
  output: string,
  points: readonly BeatPoint[],
): Promise<void> {
  await runTool(
    exec,
    "ffmpeg",
    [
      "-hide_banner",
      "-nostats",
      "-y",
      "-i",
      input,
      "-filter_complex",
      beatFilter(points),
      "-map",
      "[out]",
      ...TAKE_FORMAT,
      output,
    ],
    { cwd, timeoutMs: BEAT_TIMEOUT_MS },
  );
}
