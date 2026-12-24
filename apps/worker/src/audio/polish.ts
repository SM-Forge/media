import { rename } from "node:fs/promises";
import { join } from "node:path";
import type { Exec } from "@media/agents";
import {
  DEFAULT_VOICE_SETTINGS,
  VOICE_TARGETS,
  type VoiceSettings,
} from "@media/schema";
import { JobFailure } from "../handlers.js";
import { runTool } from "./tools.js";

/**
 * Silences longer than this are cut down to it; the detection window adds
 * ≈ 20 ms. A sentence end keeps a short breath; section changes get a longer
 * beat afterwards (`BEAT_MS`, V1-29a). It was 0.35 s: every sentence ended
 * on the same long gap (#42).
 */
export const GAP_CUT_S = DEFAULT_VOICE_SETTINGS.pauseMs / 1000;
const SILENCE_DB = -50;

/**
 * PRD FR-VO-2, in its order: 1. noise reduction, 2. EQ (rumble cut, less
 * mud, more presence), 3. gaps cut, 4. loudness: a gentle compressor so
 * the normaliser reaches −14 LUFS under the true-peak ceiling, then
 * two-pass `loudnorm` (`LOUDNORM`). The Voice Lab adjusts 1 to 3 (FR-VO-7):
 * each step of warmth is 1.5 dB around 250 Hz, each step of clarity 1.25 dB
 * around 3.5 kHz.
 */
export function polishFilters(settings: VoiceSettings = {}): string {
  const s = { ...DEFAULT_VOICE_SETTINGS, ...settings };
  return [
    `afftdn=nr=${s.noiseReduction}:nf=-50`,
    "highpass=f=80",
    `equalizer=f=250:t=q:w=1:g=${-2 + 1.5 * s.warmth}`,
    `equalizer=f=3500:t=q:w=1.2:g=${2 + 1.25 * s.clarity}`,
    `silenceremove=start_periods=1:start_threshold=${SILENCE_DB}dB:stop_periods=-1:stop_duration=${s.pauseMs / 1000}:stop_threshold=${SILENCE_DB}dB:stop_silence=0`,
    "acompressor=threshold=-24dB:ratio=3:attack=5:release=80:makeup=2",
  ].join(",");
}
/**
 * The chain of a directed voice (V12-21): its script sets the pauses, it has
 * no noise to remove, and its loud and soft words are the acting, so the
 * compressor is gentle and slow. The one the owner approved.
 */
export function gentleFilters(settings: VoiceSettings = {}): string {
  const s = { ...DEFAULT_VOICE_SETTINGS, ...settings };
  return [
    "highpass=f=70",
    `equalizer=f=220:t=q:w=1:g=${-1.5 + 1.5 * s.warmth}`,
    `equalizer=f=3500:t=q:w=1:g=${2.5 + 1.25 * s.clarity}`,
    "equalizer=f=9500:t=q:w=0.8:g=2",
    "acompressor=threshold=-20dB:ratio=2.5:attack=8:release=120:makeup=2",
  ].join(",");
}
/** The chain of a voice without settings. */
export const POLISH_FILTERS = polishFilters();
export const LOUDNORM = `loudnorm=I=${VOICE_TARGETS.integratedLufs}:TP=-1.5:LRA=11`;
/** The take's format: 48 kHz mono, 16-bit WAV, as the final render expects. */
export const TAKE_FORMAT = ["-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le"];
const POLISH_TIMEOUT_MS = 3 * 60 * 1000;

export interface LoudnormMeasure {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
  target_offset: string;
}

/** The JSON block `loudnorm=print_format=json` prints at the end of the first pass. */
export function parseLoudnorm(stderr: string): LoudnormMeasure {
  const block = /\{[^{}]*"input_i"[^{}]*\}/.exec(stderr)?.[0];
  const keys = [
    "input_i",
    "input_tp",
    "input_lra",
    "input_thresh",
    "target_offset",
  ] as const;
  let parsed: Record<string, unknown> = {};
  try {
    parsed = block ? (JSON.parse(block) as Record<string, unknown>) : {};
  } catch {
    // reported below as a missing measurement
  }
  for (const key of keys)
    if (!Number.isFinite(Number(parsed[key])))
      throw new JobFailure(
        "error",
        `ffmpeg loudnorm gave no ${key}: is the take silent?`,
      );
  return Object.fromEntries(
    keys.map((k) => [k, String(parsed[k])]),
  ) as unknown as LoudnormMeasure;
}

/** The second pass: the same chain, normalised linearly with the first pass's measurements. */
export function secondPassFilter(
  m: LoudnormMeasure,
  filters = POLISH_FILTERS,
): string {
  return `${filters},${LOUDNORM}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
}

/** Runs the polish chain on `input` and writes the take to `output` (both inside `cwd`). */
export async function polish(
  exec: Exec,
  cwd: string,
  input: string,
  output: string,
  settings?: VoiceSettings,
): Promise<void> {
  const filters = polishFilters(settings);
  const opts = { cwd, timeoutMs: POLISH_TIMEOUT_MS };
  const first = await runTool(
    exec,
    "ffmpeg",
    [
      "-hide_banner",
      "-nostats",
      "-i",
      input,
      "-af",
      `${filters},${LOUDNORM}:print_format=json`,
      "-f",
      "null",
      "-",
    ],
    opts,
  );
  const measured = parseLoudnorm(first.stderr);
  await runTool(
    exec,
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      input,
      "-af",
      secondPassFilter(measured, filters),
      ...TAKE_FORMAT,
      output,
    ],
    opts,
  );
}

/**
 * Polishes a directed voice: `loudnorm` would even out its loud and soft
 * parts, so the take only gets one gain and a limiter ({@link raise}) after.
 */
export async function polishGently(
  exec: Exec,
  cwd: string,
  input: string,
  output: string,
  settings?: VoiceSettings,
): Promise<void> {
  await runTool(
    exec,
    "ffmpeg",
    [
      ...["-hide_banner", "-loglevel", "error", "-y", "-i", input],
      ...["-af", gentleFilters(settings), ...TAKE_FORMAT, output],
    ],
    { cwd, timeoutMs: POLISH_TIMEOUT_MS },
  );
}

/**
 * Brings a take that missed the loudness target to it, in place: gain, with a
 * limiter under the same peak ceiling. `loudnorm` cannot raise a take of a
 * second or two whose peaks are already at the ceiling; longer takes never
 * need this.
 */
export async function raise(
  exec: Exec,
  cwd: string,
  take: string,
  integratedLufs: number,
): Promise<void> {
  const gain = VOICE_TARGETS.integratedLufs - integratedLufs;
  await runTool(
    exec,
    "ffmpeg",
    [
      "-hide_banner",
      "-nostats",
      "-y",
      "-i",
      take,
      "-af",
      `volume=${gain.toFixed(1)}dB,alimiter=limit=0.84:level=0:attack=2:release=50`,
      ...TAKE_FORMAT,
      "raised.wav",
    ],
    { cwd, timeoutMs: POLISH_TIMEOUT_MS },
  );
  await rename(join(cwd, "raised.wav"), join(cwd, take));
}
