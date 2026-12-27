import { join } from "node:path";
import { readFile } from "node:fs/promises";
import type { Exec } from "@media/agents";
import {
  contrast,
  type ThumbnailBlock,
  type ThumbnailDrawn,
} from "@media/scenes";
import { runTool } from "../audio/tools.js";

// V12-100: whether words stand out from the picture behind them. Measured on
// the image drawn without its words, where only the pixels can tell.

export const GROUND = { width: 216, height: 384 } as const;
/** Large type needs 3 to 1 (WCAG); a few bright specks behind it do no harm. */
const TYPICAL = 3;
const WORST = 1.9;
const WORST_PART = 0.08;

const hex = (rgb: Uint8Array, at: number): string =>
  `#${[0, 1, 2].map((k) => rgb[at + k]!.toString(16).padStart(2, "0")).join("")}`;

/** Which of the texts on a picture cannot be read well; `rgb` is the ground at `GROUND`'s size. */
export function unreadable(
  blocks: readonly ThumbnailBlock[],
  rgb: Uint8Array,
): ThumbnailBlock[] {
  const scale = GROUND.width / 1080;
  return blocks.filter((b) => {
    if (b.on) return false;
    const found: number[] = [];
    const [left, right] = [b.x, b.x + b.width].map((n) =>
      Math.round(n * scale),
    );
    const [top, bottom] = [b.y, b.y + b.height].map((n) =>
      Math.round(n * scale),
    );
    for (let y = top!; y < bottom!; y += 1)
      for (let x = left!; x < right!; x += 1)
        found.push(contrast(b.colour, hex(rgb, (y * GROUND.width + x) * 3)));
    found.sort((a, z) => a - z);
    const at = (part: number) => found[Math.floor(found.length * part)] ?? 21;
    return at(0.5) < TYPICAL || at(WORST_PART) < WORST;
  });
}

/** The same for an image drawn without its words, as a file. */
export async function unreadableOn(
  file: string,
  drawn: ThumbnailDrawn,
  { exec, dir }: { exec: Exec; dir: string },
): Promise<ThumbnailBlock[]> {
  if (drawn.blocks.every((b) => b.on)) return [];
  const raw = join(dir, "ground.rgb");
  await runTool(
    exec,
    "ffmpeg",
    [
      ...["-hide_banner", "-loglevel", "error", "-y", "-i", file],
      ...["-vf", `scale=${GROUND.width}:${GROUND.height}`],
      ...["-f", "rawvideo", "-pix_fmt", "rgb24", raw],
    ],
    { cwd: dir, timeoutMs: 60_000 },
  );
  return unreadable(drawn.blocks, new Uint8Array(await readFile(raw)));
}
