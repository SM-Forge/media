import { open } from "node:fs/promises";
import { join } from "node:path";
import type { Exec } from "@media/agents";
import type { FilmFinding, FilmRedo } from "@media/schema";
import { runTool } from "../audio/tools.js";

// V12-46: a picture that is dead, empty or has a hole. Measured small, frame
// by frame. The limits come from ten films (2026-12-26): the ones the owner
// accepted stay under them, the ones with a known fault go over.

const TIMEOUT_MS = 5 * 60 * 1000;
const FPS = 30;
export const SMALL = { width: 108, height: 192 } as const;
const PIXELS = SMALL.width * SMALL.height;
const FRAME_BYTES = PIXELS * 3;

/** The captions are under this line: they move over a dead picture too. */
const PICTURE = SMALL.width * 140;
/** Slow movement shows over a third of a second. */
const APART = 10;
/** A pixel that differs by more than this has changed. */
const CHANGED = 6;
/** Nothing moves when less than this part of the pixels changes. The accepted films hold still for 1.2 s at most. */
const STILL_PART = 0.002;
const STILL_MS = 1_800;
/** The brightest and the darkest of an empty picture are this close. A fade is as empty, for 0.3 s. */
const EMPTY_RANGE = 12;
const EMPTY_MS = 500;
/** A picture nobody drew is one flat colour. A dark scene that waits for its words has its ground, its light and its grain (V14-7). */
const FLAT_RANGE = 2;

/** Whether the picture above the captions is one flat colour. */
export function isFlat(grey: Uint8Array): boolean {
  let [low, high] = [255, 0];
  for (let p = 0; p < PICTURE; p += 1) {
    low = Math.min(low, grey[p]!);
    high = Math.max(high, grey[p]!);
  }
  return high - low <= FLAT_RANGE;
}

/** Blocks of 8 × 8 small pixels, where a tile of the browser would be missing (V12-38). */
const CELL = 8;
const ACROSS = Math.floor(SMALL.width / CELL);
const DOWN = Math.floor(SMALL.height / CELL);
const CELLS = ACROSS * DOWN;
/** The accepted films have 13 blocks at most that look like a hole for one frame, the broken ones 16 to 112. */
const HOLE_CELLS = 15;
/** Holes this close to each other are one thing to look at. */
const SAME_MOMENT = 2 * FPS;

interface Frame {
  grey: Uint8Array;
  /** The mean colour of each block, and how far its colours are apart. */
  means: Float32Array;
  ranges: Uint8Array;
}

function measured(rgb: Uint8Array): Frame {
  const grey = new Uint8Array(PIXELS);
  for (let p = 0; p < PIXELS; p += 1)
    grey[p] =
      0.299 * rgb[p * 3]! + 0.587 * rgb[p * 3 + 1]! + 0.114 * rgb[p * 3 + 2]!;
  const means = new Float32Array(CELLS * 3);
  const ranges = new Uint8Array(CELLS);
  for (let c = 0; c < CELLS; c += 1) {
    const [left, top] = [(c % ACROSS) * CELL, Math.floor(c / ACROSS) * CELL];
    for (let k = 0; k < 3; k += 1) {
      let [low, high, sum] = [255, 0, 0];
      for (let y = top; y < top + CELL; y += 1)
        for (let x = left; x < left + CELL; x += 1) {
          const v = rgb[(y * SMALL.width + x) * 3 + k]!;
          low = Math.min(low, v);
          high = Math.max(high, v);
          sum += v;
        }
      means[c * 3 + k] = sum / (CELL * CELL);
      ranges[c] = Math.max(ranges[c]!, high - low);
    }
  }
  return { grey, means, ranges };
}

function changedPart(a: Uint8Array, b: Uint8Array): number {
  let n = 0;
  for (let p = 0; p < PICTURE; p += 1)
    if (Math.abs(a[p]! - b[p]!) > CHANGED) n += 1;
  return n / PICTURE;
}

/** How far the dark and the bright parts are apart, without the 2 % at each end. */
function rangeOf(grey: Uint8Array): number {
  const counts = new Uint32Array(256);
  for (let p = 0; p < PICTURE; p += 1) counts[grey[p]!]! += 1;
  const level = (part: number) => {
    let seen = 0;
    return counts.findIndex((n) => (seen += n) > PICTURE * part);
  };
  return level(0.98) - level(0.02);
}

/** The blocks that are flat in `b` while the frames around it agree on what is there. */
function holes(a: Frame, b: Frame, c: Frame): number {
  const apart = (x: Frame, y: Frame, cell: number) =>
    Math.max(
      ...[0, 1, 2].map((k) =>
        Math.abs(x.means[cell * 3 + k]! - y.means[cell * 3 + k]!),
      ),
    );
  let n = 0;
  for (let i = 0; i < CELLS; i += 1)
    if (
      b.ranges[i]! <= 4 &&
      Math.min(a.ranges[i]!, c.ranges[i]!) > 14 &&
      apart(a, b, i) > 10 &&
      apart(b, c, i) > 10 &&
      apart(a, c, i) < 12
    )
      n += 1;
  return n;
}

const msAt = (frame: number) => Math.round((frame * 1000) / FPS);
const inSeconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** Follows the frames of a film, and says what is wrong with its picture. */
export class PictureWatch {
  private frame = 0;
  private readonly last: Frame[] = [];
  private stillFrom: number | null = null;
  private emptyFrom: number | null = null;
  /** Of the empty frames, those with nothing drawn at all. */
  private flat = 0;
  private holeAt = -Infinity;
  private readonly found: FilmFinding[] = [];

  /** The next frame, `SMALL` in size, three bytes a pixel. */
  next(rgb: Uint8Array): void {
    const now = measured(rgb);
    const before = this.last[this.last.length - APART];
    const still =
      before !== undefined && changedPart(before.grey, now.grey) < STILL_PART;
    if (still) this.stillFrom ??= this.frame - APART;
    else this.endStill();
    if (rangeOf(now.grey) < EMPTY_RANGE) {
      this.emptyFrom ??= this.frame;
      if (isFlat(now.grey)) this.flat += 1;
    } else this.endEmpty();
    const [a, b] = this.last.slice(-2);
    if (a && b && holes(a, b, now) >= HOLE_CELLS) {
      if (this.frame - this.holeAt > SAME_MOMENT)
        this.say(
          this.frame - 1,
          "A part of the picture is missing for a moment.",
          "final",
        );
      this.holeAt = this.frame;
    }
    this.last.push(now);
    if (this.last.length > APART) this.last.shift();
    this.frame += 1;
  }

  end(): FilmFinding[] {
    this.endStill();
    this.endEmpty();
    return this.found;
  }

  private endStill(): void {
    if (this.stillFrom === null) return;
    const ms = msAt(this.frame - this.stillFrom);
    // An empty picture is said to be empty, not still.
    if (ms >= STILL_MS && this.emptyFrom === null)
      this.say(this.stillFrom, `Nothing moves for ${inSeconds(ms)}.`);
    this.stillFrom = null;
  }

  private endEmpty(): void {
    if (this.emptyFrom === null) return;
    const ms = msAt(this.frame - this.emptyFrom);
    if (ms >= EMPTY_MS)
      this.say(
        this.emptyFrom,
        `The picture is empty for ${inSeconds(ms)}.`,
        // Almost empty can be meant: a night sky before the words land.
        msAt(this.flat) >= EMPTY_MS ? "final" : undefined,
      );
    this.emptyFrom = null;
    this.flat = 0;
  }

  private say(frame: number, what: string, redo?: FilmRedo): void {
    this.found.push({
      check: "picture",
      atMs: msAt(frame),
      what,
      ...(redo && { redo }),
    });
  }
}

/** Looks at every frame of a film of the job's folder. */
export async function pictureFindings(
  exec: Exec,
  cwd: string,
  film: string,
): Promise<FilmFinding[]> {
  const raw = "small.rgb";
  await runTool(
    exec,
    "ffmpeg",
    [
      ...["-hide_banner", "-loglevel", "error", "-y", "-i", film, "-an"],
      ...["-vf", `scale=${SMALL.width}:${SMALL.height}:flags=area`],
      ...["-f", "rawvideo", "-pix_fmt", "rgb24", raw],
    ],
    { cwd, timeoutMs: TIMEOUT_MS },
  );
  const watch = new PictureWatch();
  // About 160 MB for a minute and a half: one frame at a time.
  const file = await open(join(cwd, raw), "r");
  try {
    const rgb = new Uint8Array(FRAME_BYTES);
    while ((await file.read(rgb, 0, FRAME_BYTES)).bytesRead === FRAME_BYTES)
      watch.next(rgb);
  } finally {
    await file.close();
  }
  return watch.end();
}
