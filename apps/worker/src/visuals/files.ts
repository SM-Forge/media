import { open, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Exec } from "@media/agents";
import { runTool } from "../audio/tools.js";
import { VisualProblem } from "./problem.js";
import type { PublicWeb } from "./web.js";

/** The longest side kept: enough to move over a 1080 × 1920 frame. */
const MAX_SIDE = 2560;
/**
 * The shorter side of the smallest picture and clip kept. A picture under 600
 * px is for a card only (`isSmallPicture`, V12-36): the storyboard is told so.
 */
const MIN_SIDE = { image: 320, video: 360 } as const;
/** What a scene can use of a clip; the rest would only fill the storage. */
export const CLIP_SECONDS = 30;
const TOOL_TIMEOUT_MS = 3 * 60 * 1000;

const LIMITS = {
  image: {
    maxBytes: 40 * 1024 * 1024,
    timeoutMs: 60_000,
    types: /^(image\/|application\/octet-stream|binary\/octet-stream)/,
  },
  video: {
    maxBytes: 300 * 1024 * 1024,
    timeoutMs: 180_000,
    types:
      /^(video\/|application\/ogg|application\/octet-stream|binary\/octet-stream)/,
  },
} as const;

/** The real format of a file, from its first bytes; what the site calls it does not count. */
function formatOf(head: Buffer): "image" | "video" | undefined {
  const hex = head.toString("hex");
  const text = head.toString("latin1");
  if (
    /^(ffd8ff|89504e470d0a)/.test(hex) ||
    text.startsWith("GIF8") ||
    (text.startsWith("RIFF") && text.startsWith("WEBP", 8))
  )
    return "image";
  // MP4 and MOV, WebM, Ogg.
  if (
    text.startsWith("ftyp", 4) ||
    hex.startsWith("1a45dfa3") ||
    text.startsWith("OggS")
  )
    return "video";
  return undefined;
}

export interface MediaFile {
  path: string;
  mime: string;
  width: number;
  height: number;
  durationMs?: number;
}

/** ffmpeg reads this one file and nothing else, whatever the file asks for. */
const ONLY_THE_FILE = ["-protocol_whitelist", "file"];

async function probe(
  exec: Exec,
  cwd: string,
  file: string,
): Promise<{ width: number; height: number; durationMs: number }> {
  const { stdout } = await runTool(
    exec,
    "ffprobe",
    [
      ...["-v", "error", ...ONLY_THE_FILE, "-select_streams", "v:0"],
      ...["-show_entries", "stream=width,height:format=duration"],
      ...["-of", "json", file],
    ],
    { cwd, timeoutMs: TOOL_TIMEOUT_MS },
  );
  const { streams, format } = JSON.parse(stdout) as {
    streams?: { width?: number; height?: number }[];
    format?: { duration?: string };
  };
  return {
    width: streams?.[0]?.width ?? 0,
    height: streams?.[0]?.height ?? 0,
    durationMs: Math.round(Number(format?.duration ?? 0) * 1000),
  };
}

/** Downloads a picture or a clip and makes a clean copy of it: a known format and size, no sound, no hidden data. */
export async function mediaFile(
  { exec, web }: { exec: Exec; web: PublicWeb },
  kind: "image" | "video",
  address: string,
  cwd: string,
  name: string,
  signal: AbortSignal,
): Promise<MediaFile> {
  const raw = join(cwd, `${name}.raw`);
  await web.save(address, raw, LIMITS[kind], signal);
  const handle = await open(raw, "r");
  const head = Buffer.alloc(16);
  try {
    await handle.read(head, 0, head.length, 0);
  } finally {
    await handle.close();
  }
  if (formatOf(head) !== kind)
    throw new VisualProblem(
      kind === "image" ? "the file is not a picture" : "the file is not a clip",
    );
  const png = head.toString("latin1", 1, 4) === "PNG";
  const file =
    kind === "video" ? `${name}.mp4` : png ? `${name}.png` : `${name}.jpg`;
  const fit = (side: number, even: boolean) =>
    `scale='min(${side},iw)':'min(${side},ih)':force_original_aspect_ratio=decrease${even ? ":force_divisible_by=2" : ""}`;
  await runTool(
    exec,
    "ffmpeg",
    [
      ...["-hide_banner", "-loglevel", "error", "-y", ...ONLY_THE_FILE],
      ...["-i", raw, "-map", "0:v:0", "-map_metadata", "-1"],
      ...(kind === "image"
        ? ["-frames:v", "1", "-vf", fit(MAX_SIDE, false), "-q:v", "2"]
        : [
            ...["-t", String(CLIP_SECONDS), "-an", "-vf", fit(1920, true)],
            ...["-c:v", "libx264", "-preset", "veryfast", "-crf", "23"],
            ...["-pix_fmt", "yuv420p", "-movflags", "+faststart"],
          ]),
      file,
    ],
    { cwd, timeoutMs: TOOL_TIMEOUT_MS },
  );
  const { width, height, durationMs } = await probe(exec, cwd, file);
  if (Math.min(width, height) < MIN_SIDE[kind])
    throw new VisualProblem("it is too small to look sharp");
  const path = join(cwd, file);
  if ((await stat(path)).size === 0)
    throw new VisualProblem("the file could not be read");
  return {
    path,
    mime: kind === "video" ? "video/mp4" : png ? "image/png" : "image/jpeg",
    width,
    height,
    ...(kind === "video" ? { durationMs: Math.max(1, durationMs) } : {}),
  };
}
