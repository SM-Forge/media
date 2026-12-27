import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Exec } from "@media/agents";
import { DEFAULT_BRAND_KIT, type SceneVisual } from "@media/scenes";
import {
  safeZoneFor,
  visualNames,
  visualsShown,
  type Storyboard,
  type StoryboardInput,
  type Visual,
} from "@media/schema";
import { runTool } from "./audio/tools.js";
import type { DrawingTools } from "./drawing.js";
import type { JobContext } from "./handlers.js";
import type { BoardSheet, VisualPicture } from "./prompts/storyboard.js";

// V12-28: what the storyboard agent sees. The research's pictures, with lines
// to measure on, and stills of its own plan as the video would show it.

const TOOL_TIMEOUT_MS = 2 * 60 * 1000;
/** The longest side of a picture: enough to read a headline, few tokens. */
const SIDE = 1000;
const PAGE_SIDE = 1400;
/** A clip's moments in one picture, three across. */
const CLIP_FRAMES = 6;

/** Lines on every tenth, thicker in the middle. */
export const RULER =
  "drawgrid=w=iw/10:h=ih/10:t=1:c=0xff2bd6@0.55,drawgrid=w=iw/2:h=ih/2:t=3:c=0xff2bd6@0.6";
const fit = (side: number) =>
  `scale=${side}:${side}:force_original_aspect_ratio=decrease`;

async function pictureOf(
  name: string,
  v: Visual,
  dir: string,
  exec: Exec,
  studio: JobContext["studio"],
  side: number,
): Promise<VisualPicture> {
  const raw = join(dir, `${name}.raw`);
  await writeFile(raw, await studio.download(await studio.assetUrl(v.assetId)));
  const file = join(dir, `${name}.jpg`);
  const step = (v.durationMs ?? 0) / CLIP_FRAMES;
  const filter =
    v.kind === "video"
      ? `fps=${1000 / step}:round=up,${fit(side / 2)},${RULER},tile=3x${CLIP_FRAMES / 3}`
      : `${fit(v.kind === "page" ? PAGE_SIDE : side)},${RULER}`;
  await runTool(
    exec,
    "ffmpeg",
    [
      ...["-hide_banner", "-loglevel", "error", "-y"],
      ...["-protocol_whitelist", "file", "-i", raw],
      ...["-vf", filter, "-frames:v", "1", "-q:v", "4", file],
    ],
    { cwd: dir, timeoutMs: TOOL_TIMEOUT_MS },
  );
  return {
    name,
    file,
    ...(v.kind === "video" && {
      frames: Array.from({ length: CLIP_FRAMES }, (_, i) => i * step),
    }),
  };
}

/** The research's pictures as files. One that cannot be had is only described. */
export async function visualPictures(
  { visuals }: Pick<StoryboardInput, "visuals">,
  { exec }: Pick<DrawingTools, "exec">,
  ctx: Pick<JobContext, "workdir" | "studio" | "signal">,
  side = SIDE,
): Promise<VisualPicture[]> {
  const dir = await mkdtemp(join(ctx.workdir, "visuals-"));
  const names = [...visualNames(visuals).keys()];
  const found = await Promise.all(
    visuals.map((v, i) =>
      // A logo is known by its name, and is a drawing no agent can open.
      v.kind === "logo"
        ? undefined
        : pictureOf(names[i]!, v, dir, exec, ctx.studio, side).catch(() => {
            ctx.signal.throwIfAborted();
            return undefined;
          }),
    ),
  );
  return found.filter((p) => p !== undefined);
}

/** Stills a sheet holds: small enough to read, large enough to judge. */
export const BOARD_SHEET = { stills: 12, across: 6, scale: 0.34 } as const;
/** The moments of a scene: once its first things are there, and just before the cut. */
const MOMENTS = [0.45, 0.93];

/** The whole plan in a few pictures, as the video would show it. */
export async function boardSheets(
  storyboard: Storyboard,
  input: StoryboardInput,
  { exec, stills }: Pick<DrawingTools, "exec" | "stills">,
  ctx: Pick<JobContext, "workdir" | "studio" | "signal">,
): Promise<BoardSheet[]> {
  const dir = await mkdtemp(join(ctx.workdir, "board-"));
  const shown = visualsShown(storyboard.scenes);
  const visuals: SceneVisual[] = await Promise.all(
    input.visuals
      .filter((v) => shown.includes(v.assetId))
      .map(async (v) => ({ ...v, url: await ctx.studio.assetUrl(v.assetId) })),
  );
  const moments = storyboard.scenes.flatMap((s) =>
    MOMENTS.map((q) => ({
      scene: s.id,
      ms: s.startMs + (s.endMs - s.startMs) * q,
    })),
  );
  const { stills: size, across, scale } = BOARD_SHEET;
  await stills({
    inputProps: {
      storyboard,
      brandKit: input.brandKit ?? DEFAULT_BRAND_KIT,
      zone: safeZoneFor([]),
      audioSrc: null,
      visuals,
    },
    frames: moments.map((m) => Math.floor((m.ms / 1000) * storyboard.fps)),
    scale,
    dir,
    signal: ctx.signal,
  });
  const count = Math.ceil(moments.length / size);
  return Promise.all(
    Array.from({ length: count }, async (_, i): Promise<BoardSheet> => {
      const part = moments.slice(i * size, (i + 1) * size);
      const file = join(dir, `sheet-${i + 1}.jpg`);
      await runTool(
        exec,
        "ffmpeg",
        [
          ...["-hide_banner", "-loglevel", "error", "-y"],
          ...["-start_number", String(i * size), "-i", "%02d.jpg"],
          ...["-frames:v", "1", "-q:v", "3"],
          ...["-vf", `tile=${across}x${Math.ceil(part.length / across)}`, file],
        ],
        { cwd: dir, timeoutMs: TOOL_TIMEOUT_MS },
      );
      return { file, stills: part };
    }),
  );
}
