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

/** A stretch of the take below {@link GAP_DB}, in ms. */
export interface Silence {
  startMs: number;
  endMs: number;
}

export interface TakeMeasure {
  durationMs: number;
  integratedLufs: number;
  truePeakDb: number;
  longestGapMs: number;
  /** In order; the lip sync rests the mouth in them (V11-02b). */
  silences: Silence[];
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
    silences: parseSilences(stderr),
  };
}

/**
 * Pairs `silence_start` with the next `silence_end`. A silence still open
 * when the take ends has no end line: it ends with the take (`Infinity`
 * here, clamped by {@link measureTake}).
 */
function parseSilences(stderr: string): Silence[] {
  const silences: Silence[] = [];
  let open: number | null = null;
  for (const m of stderr.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    const ms = Math.max(0, Math.round(Number(m[2]) * 1000));
    if (m[1] === "start") open = ms;
    else if (open !== null) {
      silences.push({ startMs: open, endMs: ms });
      open = null;
    }
  }
  if (open !== null) silences.push({ startMs: open, endMs: Infinity });
  return silences;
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
  const durationMs = Math.round(seconds * 1000);
  const measured = parseMeasure(run.stderr);
  return {
    durationMs,
    ...measured,
    silences: measured.silences.flatMap((s) => {
      const endMs = Math.min(s.endMs, durationMs);
      return endMs > s.startMs ? [{ startMs: s.startMs, endMs }] : [];
    }),
  };
}
