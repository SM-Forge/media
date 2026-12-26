import { createHash } from "node:crypto";
import {
  cp,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { release } from "node:os";
import { join } from "node:path";
import {
  captionGroups,
  frameAt,
  OVERLAP_MS,
  transitions,
  type StoryboardVideoProps,
} from "@media/scenes";
import { visualsShown } from "@media/schema";

const rendererVersion = (
  createRequire(import.meta.url)("@remotion/renderer/package.json") as {
    version: string;
  }
).version;

export const encoder = {
  codec: "h264-ts",
  muted: true,
  pixelFormat: "yuv420p",
  colorSpace: "bt709",
  crf: 18,
  x264Preset: "medium",
} as const;

export type Range = [number, number];
export interface ScenePart {
  frames: Range;
  key: string;
}

const digest = (data: Uint8Array | string) =>
  createHash("sha256").update(data).digest("hex");

/** Hash the actual browser build, including fonts, even for an unpublished change. */
export async function buildId(dir: string) {
  const files = await readdir(dir, { recursive: true, withFileTypes: true });
  const entries: [string, string][] = [];
  for (const file of files) {
    if (!file.isFile()) continue;
    const path = join(file.parentPath, file.name);
    entries.push([path.slice(dir.length), digest(await readFile(path))]);
  }
  return digest(JSON.stringify(entries.sort(([a], [b]) => a.localeCompare(b))));
}

function pictureExtension(kind: string, bytes: Uint8Array) {
  if (kind === "video") return "mp4";
  if (kind === "logo") return "svg";
  return bytes[0] === 137 ? "png" : "jpg";
}

/**
 * Serve the bytes we hashed, once per job, from Remotion's own local bundle.
 * The copy contains only public bundle files and the pictures used by this film.
 * A fresh signature cannot change a part's name or leak into the store.
 */
export async function localPictures(
  dir: string,
  bundle: string,
  video: StoryboardVideoProps,
  download: (url: string) => Promise<Uint8Array>,
  signal?: AbortSignal,
) {
  const serveUrl = await mkdtemp(join(dir, "film-"));
  const clean = () => rm(serveUrl, { recursive: true, force: true });
  try {
    await cp(bundle, serveUrl, { recursive: true });
    const build = await buildId(serveUrl);
    const visuals = [];
    for (const v of video.visuals ?? []) {
      signal?.throwIfAborted();
      const bytes = await download(v.url);
      const ext = pictureExtension(v.kind, bytes);
      const file = digest(bytes) + "." + ext;
      await writeFile(join(serveUrl, file), bytes);
      visuals.push({ ...v, url: "/" + file });
    }
    return { serveUrl, build, video: { ...video, visuals }, clean };
  } catch (error) {
    await clean();
    throw error;
  }
}

/**
 * Sequence rounds both ends independently. The arriving shot owns the overlap,
 * including its outgoing neighbour and the latter's animation cues. Absolute
 * bounds also pin the text check's every-fifth-frame sampling clock.
 */
export function sceneParts(
  { storyboard: s, brandKit, zone, avatar, visuals }: StoryboardVideoProps,
  build: string,
  settings: Readonly<Record<string, unknown>> = encoder,
): ScenePart[] {
  const { scenes, captions, look, sober, fps, width, height, language } = s;
  const into = transitions(scenes, sober ?? false);
  const groups = captionGroups(
    captions.words,
    scenes.map((shot) => shot.startMs),
  );
  const common = {
    build,
    rendererVersion,
    osRelease: release(),
    settings,
    brandKit,
    zone,
    avatar,
    width,
    height,
    fps,
    language,
    look,
    sober,
    overlap: OVERLAP_MS,
    style: captions.style,
  };
  return scenes.map((shot, i) => {
    const first = frameAt(shot.startMs, fps);
    const end = frameAt(shot.endMs, fps);
    const frames: Range = [first, end - 1];
    const visible = scenes.slice(look && i ? i - 1 : i, i + 1);
    const ids = visualsShown(visible);
    const start = visible[0]!.startMs;
    // cueTime also searches 2.5 seconds before the shot. Use both the raw
    // (caption) and frame-rounded (scene) clocks, including their boundaries.
    const from = Math.min(start, (frameAt(start, fps) * 1000) / fps) - 2500;
    const to = Math.max(shot.endMs, (end * 1000) / fps);
    const words = captions.words.filter(
      (w) => w.endMs >= from && w.startMs <= to,
    );
    // LookCaptions leads speech by 30 ms; a group can include later words.
    // The older styles group across cuts, even holding a phrase through silence.
    const shown = look
      ? groups.filter(
          (group, k) =>
            group[0]!.startMs <= ((end - 1) * 1000) / fps + 30 &&
            (groups[k + 1]?.[0]?.startMs ?? Infinity) >= (first * 1000) / fps,
        )
      : captions;
    const key = digest(
      JSON.stringify({
        ...common,
        frames,
        visible,
        words,
        shown,
        into: into.slice(Math.max(0, i - 1), i + 1),
        way: i % 2,
        mouth: s.mouthCues?.filter(
          (c) => c.endMs >= shot.startMs - 1000 / fps && c.startMs <= to,
        ),
        pictures: (visuals ?? []).filter((v) => ids.includes(v.assetId)),
      }),
    );
    return { frames, key };
  });
}
