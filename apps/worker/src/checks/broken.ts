import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Exec } from "@media/agents";
import { cueTime, sceneByRef } from "@media/scenes";
import {
  cuesOf,
  spokenSpans,
  type BrokenFilm,
  type CaptionWord,
  type FilmBreak,
  type SceneUse,
} from "@media/schema";
import { runTool, toolEnv } from "../audio/tools.js";
import { JobFailure } from "../handlers.js";
import { isFlat, SMALL } from "./picture.js";

// V14-7 (FR-RD-4, ADR-M26): is the finished file broken? Measured on the very
// file that is posted, without an AI. A film that is broken is never posted, so
// each limit is far from what a good one shows: 42 finals of the owner
// (2026-12-28) give the numbers below. The wrong size, format or loudness is
// refused before this (`checkMp4`): such a file never becomes a final.

const TIMEOUT_MS = 5 * 60 * 1000;
const FPS = 30;
const PIXELS = SMALL.width * SMALL.height;
/** The captions are under this line: they are there without a scene too. */
const PICTURE_LINES = 140;
const CELL = 8;
const RATE = 8_000;

/** Every film measured had exactly its frames. */
const FRAMES_OFF = 3;
/** Sound that goes on after the picture. Measured: 0.02 s. */
const SOUND_OVER_MS = 1_000;
/** The last word may end in a breath. */
const LAST_WORD_MS = 100;
/**
 * One flat colour, and darker than this: black. Dark is not enough: a scene of
 * the night look that waits for its words is as dark, but its ground, its light
 * and its grain are there: 2 levels apart at least in a night sky, 3 on a black
 * photo. Only a label as small as the source of a photo may be left on it.
 */
const BLACK_LEVEL = 32;
const LABEL_PART = 0.02;
const LABEL_BRIGHT = 0.005;
const BLACK_FRAMES = FPS;
/** A block with less than this between its darkest and brightest pixel is flat. */
const FLAT = 14;
/** A scene is not there when nine of ten of its frames have so few blocks that are not flat. Measured: 22 at least. */
const SCENE_BLOCKS = 2;
const SCENE_FRAMES = FPS / 2;
/** Quieter than this there is no voice. Measured inside speech: 0.4 s at most. */
const QUIET_DB = -50;
const QUIET_MS = 1_500;
const STEP_MS = 100;

const msAt = (frame: number) => Math.round((frame * 1000) / FPS);
const frameAt = (ms: number) => Math.round((ms * FPS) / 1000);

export interface Expected {
  frames: number;
  scenes: readonly {
    startMs: number;
    endMs: number;
    /** When the first thing is to be seen in it, for a scene that waits for a word. Absent: from its start. */
    fromMs?: number | undefined;
  }[];
  words: readonly CaptionWord[];
}

/** What the storyboard draws in a scene, and from when on (V12-36: a bare one opens on a word). */
export function expectedOf(
  { scene, startMs, endMs, props }: Omit<SceneUse, "id">,
  words: readonly CaptionWord[],
): Expected["scenes"][number] {
  if (!sceneByRef(scene)?.bare) return { startMs, endMs };
  const at = cuesOf(props).flatMap(
    (cue) => cueTime(words, cue, startMs, endMs) ?? [],
  );
  if (at.length === 0) return { startMs, endMs };
  return { startMs, endMs, fromMs: startMs + Math.min(...at) * 1000 };
}

/** What is on one frame. */
export interface Seen {
  /** Nothing is drawn: the picture above the captions is one colour. */
  flat: boolean;
  /** That colour is black, but for a small label. */
  black: boolean;
  /** How many blocks of the picture have something in them. */
  blocks: number;
}

function isBlack(grey: Uint8Array): boolean {
  // The captions are no picture: they may be on it.
  const picture = grey.subarray(0, PICTURE_LINES * SMALL.width);
  let bright = 0;
  for (const v of picture) if (v >= BLACK_LEVEL) bright += 1;
  if (isFlat(grey)) return picture[0]! < BLACK_LEVEL;
  if (bright > PIXELS * LABEL_BRIGHT) return false;
  const levels = picture.toSorted();
  const at = (part: number) => levels[Math.floor(levels.length * part)]!;
  // The label has a shade too, so both ends are left out.
  return at(1 - LABEL_PART) - at(LABEL_PART) <= 1;
}

/** One frame, small and grey. */
export function lookAt(grey: Uint8Array): Seen {
  const flat = isFlat(grey);
  let blocks = 0;
  for (let top = 0; top + CELL <= PICTURE_LINES; top += CELL)
    for (let left = 0; left + CELL <= SMALL.width; left += CELL) {
      let [low, high] = [255, 0];
      for (let y = top; y < top + CELL; y += 1)
        for (let x = left; x < left + CELL; x += 1) {
          const v = grey[y * SMALL.width + x]!;
          low = Math.min(low, v);
          high = Math.max(high, v);
        }
      if (high - low > FLAT) blocks += 1;
    }
  return { flat, black: isBlack(grey), blocks };
}

/** Where the first run of at least `long` begins. */
function firstRun(
  length: number,
  long: number,
  is: (i: number) => boolean,
): number | undefined {
  let from = 0;
  for (let i = 0; i < length; i += 1) {
    if (!is(i)) from = i + 1;
    else if (i + 1 - from >= long) return from;
  }
  return undefined;
}

/** What the measured pictures and sound say; each fault once, where it begins. */
export function breaksOf(
  frames: readonly Seen[],
  sound: Int16Array,
  expected: Expected,
): FilmBreak[] {
  const found: FilmBreak[] = [];
  const say = (what: BrokenFilm, atMs: number) =>
    found.push({ what, atMs: Math.max(0, Math.round(atMs)) });
  const soundMs = (sound.length * 1000) / RATE;
  const pictureMs = msAt(frames.length);

  const lastWord = expected.words.at(-1)?.endMs ?? 0;
  if (frames.length < expected.frames - FRAMES_OFF) say("cut_off", pictureMs);
  else if (soundMs < lastWord - LAST_WORD_MS) say("cut_off", soundMs);
  else if (frames.length > expected.frames + FRAMES_OFF)
    say("length", msAt(expected.frames));
  else if (soundMs > pictureMs + SOUND_OVER_MS) say("length", pictureMs);

  const black = firstRun(frames.length, BLACK_FRAMES, (i) => frames[i]!.black);
  if (black !== undefined) say("black", msAt(black));
  /** The stretch that was said to be black. */
  const said = (i: number): boolean => {
    if (black === undefined || i < black) return false;
    for (let k = black; k <= i; k += 1) if (!frames[k]!.black) return false;
    return true;
  };

  for (const { startMs, endMs, fromMs = startMs } of expected.scenes) {
    const its = frames.slice(frameAt(startMs), frameAt(endMs));
    if (its.length < SCENE_FRAMES) continue;
    const most = (list: readonly Seen[], is: (f: Seen) => boolean) =>
      list.filter(is).length >= list.length * 0.9;
    // Before its first word a scene may show no more than its ground.
    const drawn = its.slice(frameAt(fromMs) - frameAt(startMs));
    const missing =
      most(its, (f) => f.flat || f.black) ||
      (drawn.length >= SCENE_FRAMES &&
        most(drawn, (f) => f.blocks <= SCENE_BLOCKS));
    // What has been said to be black is not said twice; a black scene too short for that is missing.
    const known = its.filter((_, i) => said(frameAt(startMs) + i)).length;
    if (missing && known < its.length / 2) {
      say("missing_scene", startMs);
      break;
    }
  }

  const level = (ms: number) => {
    const from = Math.round((ms * RATE) / 1000);
    const to = Math.min(sound.length, from + (STEP_MS * RATE) / 1000);
    let sum = 0;
    for (let i = from; i < to; i += 1) sum += (sound[i]! / 32_768) ** 2;
    return 10 * Math.log10(sum / Math.max(1, to - from) + 1e-12);
  };
  for (const { startMs, endMs } of spokenSpans(expected.words)) {
    // What is not there at all has been said to be cut off.
    const end = Math.min(endMs, soundMs);
    const quiet = firstRun(
      Math.floor((end - startMs) / STEP_MS),
      QUIET_MS / STEP_MS,
      (i) => level(startMs + i * STEP_MS) < QUIET_DB,
    );
    if (quiet === undefined) continue;
    say("silent", startMs + quiet * STEP_MS);
    break;
  }
  return found.sort((a, b) => a.atMs - b.atMs);
}

/** Reads the file to its end, once. Throws when it could not be measured: that says nothing about the film. */
export async function filmBreaks(
  exec: Exec,
  cwd: string,
  film: string,
  expected: Expected,
): Promise<FilmBreak[]> {
  const [grey, pcm] = ["broken.grey", "broken.pcm"];
  // Every damaged packet counts, and ends it.
  const read = ["-hide_banner", "-loglevel", "error", "-xerror"];
  read.push("-err_detect", "explode", "-y", "-i", film);
  const result = await exec({
    command: "ffmpeg",
    args: [
      ...read,
      ...["-map", "0:v:0"],
      ...["-vf", `scale=${SMALL.width}:${SMALL.height}:flags=area`],
      ...["-fps_mode", "passthrough"],
      ...["-f", "rawvideo", "-pix_fmt", "gray", grey],
      ...["-map", "0:a:0", "-ac", "1", "-ar", String(RATE)],
      ...["-f", "s16le", pcm],
    ],
    stdin: "",
    cwd,
    timeoutMs: TIMEOUT_MS,
    env: toolEnv(),
  });
  if (result.timedOut || result.code === null)
    throw new JobFailure(
      result.timedOut ? "timeout" : "error",
      "the finished film could not be measured",
    );
  if (result.code !== 0 || result.stderr.trim() !== "") {
    // A full disk, or a tool that is not there, is no fault of the film.
    await runTool(exec, "ffmpeg", ["-version"], { cwd, timeoutMs: TIMEOUT_MS });
    const again = await exec({
      command: "ffmpeg",
      args: [...read, "-map", "0:v:0", "-map", "0:a:0", "-f", "null", "-"],
      stdin: "",
      cwd,
      timeoutMs: TIMEOUT_MS,
      env: toolEnv(),
    });
    if (
      again.timedOut ||
      again.code === null ||
      (again.code === 0 && again.stderr.trim() === "")
    )
      throw new JobFailure("error", "the finished film could not be measured");
    return [{ what: "unreadable", atMs: 0 }];
  }
  const frames: ReturnType<typeof lookAt>[] = [];
  const file = await open(join(cwd, grey), "r");
  try {
    const pixels = new Uint8Array(PIXELS);
    while ((await file.read(pixels, 0, PIXELS)).bytesRead === PIXELS)
      frames.push(lookAt(pixels));
  } finally {
    await file.close();
  }
  const bytes = await readFile(join(cwd, pcm));
  const sound = new Int16Array(Math.floor(bytes.byteLength / 2));
  for (let i = 0; i < sound.length; i += 1) sound[i] = bytes.readInt16LE(i * 2);
  return breaksOf(frames, sound, expected);
}
