import type { Exec } from "@media/agents";
import { VOICE_TARGETS } from "@media/schema";
import { JobFailure } from "../handlers.js";
import { runTool } from "./tools.js";

/**
 * Silences longer than this are cut down to it; the detection window adds
 * ≈ 20 ms. A sentence end keeps a short breath; section changes get a longer
 * beat afterwards (`BEAT_MS`, V1-29a). It was 0.35 s: every sentence ended
 * on the same long gap (#42).
 */
export const GAP_CUT_S = 0.2;
const SILENCE_DB = -50;

/**
 * PRD FR-VO-2, in its order: 1. noise reduction, 2. EQ (rumble cut, less
 * mud, more presence), 3. gaps cut, 4. loudness: a gentle compressor so
 * the normaliser reaches −14 LUFS under the true-peak ceiling, then
 * two-pass `loudnorm` (`LOUDNORM`).
 */
export const POLISH_FILTERS = [
  "afftdn=nr=12:nf=-50",
  "highpass=f=80",
  "equalizer=f=250:t=q:w=1:g=-2",
  "equalizer=f=3500:t=q:w=1.2:g=2",
  `silenceremove=start_periods=1:start_threshold=${SILENCE_DB}dB:stop_periods=-1:stop_duration=${GAP_CUT_S}:stop_threshold=${SILENCE_DB}dB:stop_silence=0`,
  "acompressor=threshold=-24dB:ratio=3:attack=5:release=80:makeup=2",
].join(",");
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
export function secondPassFilter(m: LoudnormMeasure): string {
  return `${POLISH_FILTERS},${LOUDNORM}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
}

/** Runs the polish chain on `input` and writes the take to `output` (both inside `cwd`). */
export async function polish(
  exec: Exec,
  cwd: string,
  input: string,
  output: string,
): Promise<void> {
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
      `${POLISH_FILTERS},${LOUDNORM}:print_format=json`,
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
      secondPassFilter(measured),
      ...TAKE_FORMAT,
      output,
    ],
    opts,
  );
}
