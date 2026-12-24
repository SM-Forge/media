import { readdir } from "node:fs/promises";
import type { Exec } from "@media/agents";
import { STYLE_LIMITS } from "@media/schema";
import { JobFailure } from "../handlers.js";
import { parseMeasure } from "../audio/measure.js";
import { runTool } from "../audio/tools.js";
import { transcript } from "../audio/words.js";

const TOOL_TIMEOUT_MS = 5 * 60 * 1000;

/** FFmpeg's scene score above which a frame starts a new shot (a hard cut). */
export const CUT_THRESHOLD = 0.3;
/**
 * Above this score a frame is a visual change: a transition, a new screen or
 * a big move. Animated references rarely cut hard, so both are measured.
 */
export const CHANGE_THRESHOLD = 0.08;
/** PRD FR-CH-3: one frame every 0.5 s, tiled 6×4 on each contact sheet (12 s a sheet). */
export const SHEET = {
  fps: 2,
  columns: 6,
  rows: 4,
  width: 180,
  height: 320,
} as const;
export const SHEET_SECONDS = (SHEET.columns * SHEET.rows) / SHEET.fps;
/** The opening the hook lives in. */
const HOOK_MS = 3000;
const TRANSCRIPT_MAX = 2500;

/** What one reference measured: the facts the agent builds rules on. */
export interface ReferenceAnalysis {
  /** `ref-1`…: never the file's name. */
  name: string;
  durationS: number;
  width: number;
  height: number;
  fps: number;
  /** Shots between hard cuts. */
  shots: {
    count: number;
    perMinute: number;
    medianS: number;
    minS: number;
    maxS: number;
  };
  /** Visual changes (transitions, new screens, big moves) and when they happen. */
  changes: { count: number; perMinute: number; atS: number[] };
  /** Null when the reference has no audio or it is silent. */
  integratedLufs: number | null;
  speech: {
    language: string | null;
    words: number;
    wordsPerMinute: number;
    firstWordS: number | null;
    /** What is said in the first 3 s. */
    opening: string;
    transcript: string;
  };
  /** Contact sheets, relative to the work folder, in time order. */
  sheets: string[];
}

interface Probe {
  streams?: {
    codec_type?: string;
    width?: number;
    height?: number;
    r_frame_rate?: string;
  }[];
  format?: { duration?: string };
}

const round = (n: number, digits = 2) => Number(n.toFixed(digits));

/** The frames `select=gt(scene,…),metadata=print` printed: when, and their scene score. */
export function parseSceneChanges(
  stderr: string,
): { atS: number; score: number }[] {
  const out: { atS: number; score: number }[] = [];
  let at: number | undefined;
  for (const line of stderr.split("\n")) {
    const time = /Parsed_metadata.*?pts_time:\s*([\d.]+)/.exec(line);
    if (time) at = Number(time[1]);
    const score = /lavfi\.scene_score=([\d.]+)/.exec(line);
    if (score && at !== undefined) {
      out.push({ atS: at, score: Number(score[1]) });
      at = undefined;
    }
  }
  return out;
}

/** Shot lengths from the cuts and the length of the video. */
export function shotStats(
  cuts: readonly number[],
  durationS: number,
): ReferenceAnalysis["shots"] {
  const bounds = [0, ...cuts.filter((c) => c > 0 && c < durationS), durationS];
  const lengths = bounds
    .slice(1)
    .map((end, i) => end - bounds[i]!)
    .filter((l) => l > 0)
    .sort((a, b) => a - b);
  const mid = Math.floor(lengths.length / 2);
  const median =
    lengths.length % 2 === 1
      ? lengths[mid]!
      : (lengths[mid - 1]! + lengths[mid]!) / 2;
  return {
    count: lengths.length,
    perMinute: round((lengths.length / durationS) * 60, 1),
    medianS: round(median),
    minS: round(lengths[0]!),
    maxS: round(lengths.at(-1)!),
  };
}

/**
 * Speech rate and opening from whisper.cpp's timed words. Not pauses: its
 * word timings run into each other, so the gaps between them mean nothing.
 */
export function speechStats(
  heard: readonly { text: string; startMs: number; endMs: number }[],
  language: string | null,
  durationS: number,
): ReferenceAnalysis["speech"] {
  // Sound tags whisper.cpp writes, such as "(Music)" or "[Applause]", are not speech.
  const words = heard.filter((w) => !/^[([♪]|♪$/.test(w.text.trim()));
  const text = words.map((w) => w.text).join(" ");
  return {
    language,
    words: words.length,
    wordsPerMinute: Math.round((words.length / durationS) * 60),
    firstWordS: words[0] ? round(words[0].startMs / 1000) : null,
    opening: words
      .filter((w) => w.startMs < HOOK_MS)
      .map((w) => w.text)
      .join(" "),
    transcript:
      text.length > TRANSCRIPT_MAX ? `${text.slice(0, TRANSCRIPT_MAX)}…` : text,
  };
}

function frameRate(rate: string | undefined): number {
  const [n, d] = (rate ?? "0/1").split("/").map(Number);
  return d ? round(n! / d) : 0;
}

/**
 * Measures one reference video (PRD FR-CH-3): its format, its cuts (FFmpeg
 * scene detection), its loudness (EBU R128), what is said and when
 * (whisper.cpp, language detected), and contact sheets of one frame every
 * 0.5 s for the agent to look at.
 */
export async function analyseReference(
  exec: Exec,
  cwd: string,
  file: string,
  { name, model }: { name: string; model: string },
): Promise<ReferenceAnalysis> {
  const opts = { cwd, timeoutMs: TOOL_TIMEOUT_MS };
  const probed = await runTool(
    exec,
    "ffprobe",
    ["-v", "error", "-show_streams", "-show_format", "-of", "json", file],
    opts,
  );
  const probe = JSON.parse(probed.stdout) as Probe;
  const video = probe.streams?.find((s) => s.codec_type === "video");
  const hasAudio = probe.streams?.some((s) => s.codec_type === "audio");
  const durationS = Number(probe.format?.duration ?? 0);
  if (!video || !(durationS > 0))
    throw new JobFailure("error", `${name} is not a video ffprobe can read`);
  if (durationS * 1000 > STYLE_LIMITS.referenceMs)
    throw new JobFailure(
      "error",
      `${name} lasts ${Math.round(durationS)} s: a reference is a short video, of ${STYLE_LIMITS.referenceMs / 1000} s at most`,
    );

  const scenes = await runTool(
    exec,
    "ffmpeg",
    [
      "-hide_banner",
      "-nostats",
      "-i",
      file,
      "-an",
      "-vf",
      `select=gt(scene\\,${CHANGE_THRESHOLD}),metadata=print:key=lavfi.scene_score`,
      "-f",
      "null",
      "-",
    ],
    opts,
  );

  const changes = parseSceneChanges(scenes.stderr);

  let integratedLufs: number | null = null;
  let speech = speechStats([], null, durationS);
  if (hasAudio) {
    const loud = await runTool(
      exec,
      "ffmpeg",
      [
        "-hide_banner",
        "-nostats",
        "-i",
        file,
        "-vn",
        "-af",
        "ebur128=peak=true",
        "-f",
        "null",
        "-",
      ],
      opts,
    );
    try {
      integratedLufs = parseMeasure(loud.stderr).integratedLufs;
    } catch {
      integratedLufs = null; // silent
    }
    const heard = await transcript(exec, cwd, file, {
      model,
      language: "auto",
    });
    speech = speechStats(heard.words, heard.language, durationS);
  }

  const { fps, columns, rows, width, height } = SHEET;
  await runTool(
    exec,
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      file,
      "-vf",
      `fps=${fps},scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,tile=${columns}x${rows}`,
      "-q:v",
      "4",
      `${name}-sheet-%02d.jpg`,
    ],
    opts,
  );
  const sheets = (await readdir(cwd))
    .filter((f) => f.startsWith(`${name}-sheet-`) && f.endsWith(".jpg"))
    .sort((a, b) => a.localeCompare(b));

  return {
    name,
    durationS: round(durationS),
    width: video.width ?? 0,
    height: video.height ?? 0,
    fps: frameRate(video.r_frame_rate),
    shots: shotStats(
      changes.filter((c) => c.score > CUT_THRESHOLD).map((c) => c.atS),
      durationS,
    ),
    changes: {
      count: changes.length,
      perMinute: round((changes.length / durationS) * 60, 1),
      atS: changes.map((c) => round(c.atS, 1)),
    },
    integratedLufs,
    speech,
    sheets,
  };
}
