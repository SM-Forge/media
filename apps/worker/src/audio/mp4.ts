import { open } from "node:fs/promises";
import { join } from "node:path";
import type { Exec } from "@media/agents";
import { FINAL_SPEC } from "@media/schema";
import { JobFailure } from "../handlers.js";
import { parseMeasure } from "./measure.js";
import { runTool } from "./tools.js";

const CHECK_TIMEOUT_MS = 3 * 60 * 1000;

interface Stream {
  codec_type?: string;
  codec_name?: string;
  nb_frames?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  pix_fmt?: string;
  color_space?: string;
  color_primaries?: string;
  color_transfer?: string;
  sample_rate?: string;
  channels?: number;
}
export interface Probe {
  streams?: Stream[];
  format?: { duration?: string };
}

/** TRD §8, video stream checks shared by the silent film and the final. */
function videoIssues(probe: Probe): string[] {
  const s = FINAL_SPEC;
  const video = probe.streams?.find((x) => x.codec_type === "video");
  const issues: string[] = [];
  if (!video) return ["the file has no video stream"];
  if (video.width !== s.width || video.height !== s.height)
    issues.push(
      `the video is ${video.width}×${video.height}, not ${s.width}×${s.height}`,
    );
  if (video.r_frame_rate !== s.fps)
    issues.push(`the frame rate is ${video.r_frame_rate}, not ${s.fps}`);
  if (video.codec_name !== s.videoCodec || video.pix_fmt !== s.pixelFormat)
    issues.push(
      `the video is ${video.codec_name} ${video.pix_fmt}, not ${s.videoCodec} ${s.pixelFormat}`,
    );
  for (const key of [
    "color_space",
    "color_primaries",
    "color_transfer",
  ] as const)
    if (video[key] !== s.colorSpace)
      issues.push(`${key} is ${video[key] ?? "unset"}, not ${s.colorSpace}`);
  return issues;
}

export function mp4Issues(probe: Probe, faststart: boolean): string[] {
  const issues = videoIssues(probe);
  if (!probe.streams?.some((x) => x.codec_type === "video")) return issues;
  const s = FINAL_SPEC;
  const audio = probe.streams.find((x) => x.codec_type === "audio");
  if (!audio) issues.push("the file has no audio stream");
  else if (
    audio.codec_name !== s.audioCodec ||
    audio.sample_rate !== String(s.sampleRate) ||
    audio.channels !== s.channels
  )
    issues.push(
      `the audio is ${audio.codec_name} ${audio.sample_rate} Hz × ${audio.channels}, not ${s.audioCodec} ${s.sampleRate} Hz stereo`,
    );
  if (!faststart) issues.push("the moov atom is not at the start (+faststart)");
  return issues;
}

/** `+faststart`: the `moov` box comes before `mdat`, so players start before the download ends. */
export async function moovFirst(file: string): Promise<boolean> {
  const handle = await open(file, "r");
  try {
    const head = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    const text = head.subarray(0, bytesRead).toString("latin1");
    const moov = text.indexOf("moov");
    const mdat = text.indexOf("mdat");
    return moov >= 0 && (mdat < 0 || moov < mdat);
  } finally {
    await handle.close();
  }
}

/** Probes and measures the final MP4 against TRD §8 (PRD FR-RD-2). */
export async function checkMp4(
  exec: Exec,
  cwd: string,
  file: string,
): Promise<{
  issues: string[];
  durationMs: number;
  integratedLufs: number;
  truePeakDb: number;
}> {
  const opts = { cwd, timeoutMs: CHECK_TIMEOUT_MS };
  const probe = await inspect(exec, cwd, file);
  const loud = await runTool(
    exec,
    "ffmpeg",
    [
      "-hide_banner",
      "-nostats",
      "-i",
      file,
      "-af",
      "ebur128=peak=true",
      "-f",
      "null",
      "-",
    ],
    opts,
  );
  const { integratedLufs, truePeakDb } = parseMeasure(loud.stderr);
  return {
    issues: mp4Issues(probe, await moovFirst(join(cwd, file))),
    durationMs: Math.round(Number(probe.format?.duration ?? 0) * 1000),
    integratedLufs,
    truePeakDb,
  };
}

async function inspect(exec: Exec, cwd: string, file: string): Promise<Probe> {
  const probed = await runTool(
    exec,
    "ffprobe",
    ["-v", "error", "-show_streams", "-show_format", "-of", "json", file],
    { cwd, timeoutMs: CHECK_TIMEOUT_MS },
  );
  try {
    return JSON.parse(probed.stdout) as Probe;
  } catch {
    throw new JobFailure("error", "ffprobe printed no JSON");
  }
}

/** The same video stream as a final, with exactly the frames asked for. */
export async function checkSilent(
  exec: Exec,
  cwd: string,
  file: string,
  frames: number,
) {
  const probe = await inspect(exec, cwd, file);
  const issues = videoIssues(probe);
  if (
    Number(probe.streams?.find((s) => s.codec_type === "video")?.nb_frames) !==
    frames
  )
    issues.push("wrong number of frames");
  if (issues.length) throw new JobFailure("invalid_output", issues.join("; "));
}
