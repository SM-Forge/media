import type { Exec } from "@media/agents";
import { JobFailure } from "../handlers.js";
import { runTool } from "./tools.js";

/**
 * Gaps are measured on the polished take at −40 dBFS, stricter than the
 * −50 dB used to cut them: after the loudness gain, a quiet tail between
 * words still counts as silence.
 */
export const GAP_DB = -40;
const MEASURE_TIMEOUT_MS = 2 * 60 * 1000;

export interface TakeMeasure {
  durationMs: number;
  integratedLufs: number;
  truePeakDb: number;
  longestGapMs: number;
}

/** Reads the `ebur128` summary and the `silencedetect` lines from one FFmpeg run. */
export function parseMeasure(stderr: string): Omit<TakeMeasure, "durationMs"> {
  const summary = stderr.slice(stderr.lastIndexOf("Summary:"));
  const integrated = /Integrated loudness:\s+I:\s+(-?[\d.]+|-inf) LUFS/.exec(
    summary,
  )?.[1];
  const peak = /True peak:\s+Peak:\s+(-?[\d.]+|-inf) dBFS/.exec(summary)?.[1];
  if (integrated === undefined || peak === undefined)
    throw new JobFailure("error", "ffmpeg ebur128 printed no summary");
  if (integrated === "-inf" || peak === "-inf")
    throw new JobFailure("error", "the take is silent");
  const gaps = [...stderr.matchAll(/silence_duration: ([\d.]+)/g)].map((m) =>
    Number(m[1]),
  );
  return {
    integratedLufs: Number(integrated),
    truePeakDb: Number(peak),
    longestGapMs: Math.round(Math.max(0, ...gaps) * 1000),
  };
}

/** Measures a take: its length (ffprobe), integrated loudness and true peak (EBU R128), and its longest gap. */
export async function measureTake(
  exec: Exec,
  cwd: string,
  file: string,
): Promise<TakeMeasure> {
  const opts = { cwd, timeoutMs: MEASURE_TIMEOUT_MS };
  const probe = await runTool(
    exec,
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file],
    opts,
  );
  const seconds = Number(probe.stdout.trim());
  if (!(seconds > 0))
    throw new JobFailure("error", `ffprobe gave no duration for ${file}`);
  const run = await runTool(
    exec,
    "ffmpeg",
    [
      "-hide_banner",
      "-nostats",
      "-i",
      file,
      "-af",
      `silencedetect=n=${GAP_DB}dB:d=0.05,ebur128=peak=true`,
      "-f",
      "null",
      "-",
    ],
    opts,
  );
  return {
    durationMs: Math.round(seconds * 1000),
    ...parseMeasure(run.stderr),
  };
}
