import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Exec } from "@media/agents";
import {
  CLOSING_PAUSE_MS,
  directedGapMs,
  type Pause,
  type SpokenLine,
} from "@media/schema";
import { JobFailure } from "../handlers.js";
import { modalSay } from "./modal.js";
import { VOICE_PROJECT } from "./kokoro.js";
import { spokenNumbers } from "./numbers.js";
import { runTool } from "./tools.js";
import { whisperWords } from "./words.js";

/**
 * The pinned uv project of the directed library voice (ADR-M7, V12-21):
 * Qwen3-TTS CustomVoice on MLX, `macos-gpu` only, shipped with the worker.
 */
export const DIRECTED_PROJECT = fileURLToPath(
  new URL("../../directed/", import.meta.url),
);
/** A 60 s script takes 3 to 6 min, by how many lines are spoken again (V12-21); a long one, more. */
const SAY_TIMEOUT_MS = 30 * 60 * 1000;
const STEP_TIMEOUT_MS = 5 * 60 * 1000;
/** What `directed_tts.py` exits with when its model was never fetched. */
const NOT_INSTALLED = 3;

/** How many times each line is spoken: the engine varies, and one of four is mostly right and calm. */
export const TAKES = 4;
/** A line whose best take is further than this from the approved voice is spoken again, up to so many times more. */
const FAR = 3.5;
const RETAKES = 2;
/** The silence after a line, in ms before the tempo; measured on the take the owner approved. */
export const PAUSE_MS: Readonly<Record<Pause, number>> = {
  quick: 120,
  normal: 260,
  long: 420,
  // A breath before a reveal (V12-70): about 0.6 s in the take, and above the
  // longest `long`, so that it still reads as a pause.
  hold: 480,
  // The approved video holds 2.3 s after its strongest line (V12-35).
  rest: 2200,
};
/** Nobody pauses twice for the same time: equal pauses were heard as "too steady" (V12-21). */
const PAUSE_SWAY = [1, 0.86, 1.12, 0.94, 1.07, 0.8];

/** The silence after each line; none after the last. */
export function pausesAfter(lines: readonly SpokenLine[]): number[] {
  return lines.map((l, i) => {
    if (i === lines.length - 1) return 0;
    if (lines[i + 1]!.closing) return CLOSING_PAUSE_MS;
    // No sway: a hold that shrank would be no longer than a long pause.
    if (l.pause === "hold") return PAUSE_MS.hold;
    return Math.round(PAUSE_MS[l.pause] * PAUSE_SWAY[i % PAUSE_SWAY.length]!);
  });
}

/** The longest silence to expect in the take at `tempo`, because the script asked for it. */
export function askedGapMs(lines: readonly SpokenLine[], tempo: number) {
  return directedGapMs(Math.max(0, ...pausesAfter(lines)), tempo);
}
const HELD: ReadonlySet<Pause> = new Set(["hold", "rest"]);
/** The time the held silences take, which is not slow speech. */
export function heldMs(lines: readonly SpokenLine[], tempo: number): number {
  return pausesAfter(lines).reduce(
    (sum, ms, i) =>
      HELD.has(lines[i]!.pause) || lines[i + 1]?.closing
        ? sum + (ms - PAUSE_MS.normal) / tempo
        : sum,
    0,
  );
}

/**
 * What every line is told, before its own mood. The owner's words on the first
 * take: "too expressive … it feels like an AI doing too much human".
 */
export const BASE_DIRECTION =
  "A real person telling a friend a true story. Natural, conversational and confident, at a lively pace. Never shouting, never theatrical.";

/**
 * What the ending is told instead (V12-40): with the story's direction the
 * closing question went on like the story, then climbed on its last words.
 */
export const CLOSING_DIRECTION =
  "The story is over. The same person now talks straight to the one listening: an open, relaxed invitation to answer. Slower than before, close and easy. The last words stay soft and even. Never shouting, never theatrical.";

export function direction(mood: string | null, closing = false): string {
  const base = closing ? CLOSING_DIRECTION : BASE_DIRECTION;
  if (!mood) return base;
  const text = mood.trim().replace(/\.$/, "");
  return `${base} ${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** One take of one line, as `directed_tts.py` measured it. */
export interface LineTake {
  line: number;
  take: number;
  file: string;
  seconds: number;
  medianHz: number;
  topHz: number;
  rangeSt: number;
  /** How far above its usual pitch it ends, in semitones. */
  endSt: number;
}

const tokens = (text: string) =>
  text
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replaceAll(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean);

/** How much of `heard` is `said`, from 0 to 1: the words they share in order, over the words of both. */
export function sameWords(said: string, heard: string): number {
  const [a, b] = [tokens(said), tokens(heard)];
  if (a.length + b.length === 0) return 1;
  let row = Array.from({ length: b.length + 1 }, () => 0);
  for (const x of a) {
    const next = [0];
    b.forEach((y, j) => {
      next.push(x === y ? row[j]! + 1 : Math.max(row[j + 1]!, next[j]!));
    });
    row = next;
  }
  return (2 * row.at(-1)!) / (a.length + b.length);
}

const semitones = (hz: number, from: number) => 12 * Math.log2(hz / from);

/** The middle value of `values`; 1 when there is none. */
function median(values: number[]): number {
  const sorted = values.filter((v) => v > 0).sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 1;
}

/**
 * How far a take is from the voice the owner approved (V12-21): its register
 * near the voice's usual one, so that no line jumps; no peak that sounds like
 * a shout; a range from 8.5 semitones (flat below) to 14 (acted above);
 * and the line's usual length, since a rushed line loses its emotion. An
 * ending settles: one that climbs on its last words sounds excited.
 */
function distance(
  t: LineTake,
  usualHz: number,
  usualSec: number,
  closing: boolean,
): number {
  if (t.medianHz <= 0) return Infinity;
  const longer = t.seconds / usualSec - 1;
  return (
    Math.abs(semitones(t.medianHz, usualHz)) * 1.2 +
    Math.max(0, semitones(t.topHz, usualHz) - 7) * 1.5 +
    Math.max(0, 8.5 - t.rangeSt) * 0.8 +
    Math.max(0, t.rangeSt - 14) * 0.7 +
    Math.max(0, -longer) * 10 +
    Math.max(0, longer) * 4 +
    (closing ? Math.max(0, t.endSt - 2) : 0)
  );
}

/** Takes this close to the best-understood one count as right too: whisper mishears a little. */
const ACCURACY_MARGIN = 0.03;

export interface Pick {
  take: LineTake;
  /** How far it is from the approved voice; 0 is best. */
  distance: number;
}

/**
 * One take for each line: among the takes that say the right words, the one
 * nearest the approved voice. `heard` is what whisper.cpp heard in each file;
 * `said` holds the spellings a line may be heard as.
 */
export function pickTakes(
  said: readonly (readonly string[])[],
  takes: readonly LineTake[],
  heard: ReadonlyMap<string, string>,
  /** The line that ends the video. */
  closing?: number,
): Pick[] {
  const usualHz = median(takes.map((t) => t.medianHz));
  return said.map((spellings, line) => {
    const own = takes.filter((t) => t.line === line);
    const usualSec = median(own.map((t) => t.seconds));
    const rated = own.map((take) => ({
      take,
      accuracy: Math.max(
        ...spellings.map((s) => sameWords(s, heard.get(take.file) ?? "")),
      ),
      distance: distance(take, usualHz, usualSec, line === closing),
    }));
    const best = Math.max(...rated.map((t) => t.accuracy));
    const right = rated
      .filter((t) => t.accuracy >= best - ACCURACY_MARGIN)
      .sort((a, b) => a.distance - b.distance)[0];
    if (!right)
      throw new JobFailure("error", `the voice has no take of line ${line}`);
    return { take: right.take, distance: right.distance };
  });
}

const heardCopy = (file: string) => file.replace(/\.wav$/, ".16k.wav");

/** What whisper.cpp hears in every take; one run, so its model loads once. */
async function listen(
  exec: Exec,
  cwd: string,
  folder: string,
  files: readonly string[],
  model: string,
): Promise<Map<string, string>> {
  await runTool(
    exec,
    "whisper-cli",
    [
      ...["-m", model, "-l", "en", "-np", "-oj"],
      ...files.flatMap((f) => ["-f", join(folder, heardCopy(f))]),
    ],
    { cwd, timeoutMs: STEP_TIMEOUT_MS },
  );
  const heard = new Map<string, string>();
  for (const file of files) {
    const json: unknown = JSON.parse(
      await readFile(join(cwd, folder, `${heardCopy(file)}.json`), "utf8"),
    );
    heard.set(
      file,
      whisperWords(json)
        .map((w) => w.text)
        .join(" "),
    );
  }
  return heard;
}

/**
 * Speaks `lines` with a directed voice into `output` (FR-VO-10): each line
 * {@link TAKES} times with its mood, the lines without a good take again,
 * then the best take of each, joined. `say` is the text the engine reads (the
 * owner's spellings in, FR-VO-7).
 */
export async function directedSpeak(
  exec: Exec,
  cwd: string,
  {
    lines,
    say,
    voice,
    output,
    whisperModel,
    seed,
    project = DIRECTED_PROJECT,
    remote,
    signal = new AbortController().signal,
  }: {
    lines: readonly SpokenLine[];
    say: (text: string) => string;
    voice: string;
    output: string;
    whisperModel: string;
    seed: number;
    project?: string | undefined;
    remote?: import("../config.js").ModalVoice | undefined;
    signal?: AbortSignal;
  },
): Promise<void> {
  const python = (args: string[], timeoutMs: number) =>
    runTool(
      exec,
      "uv",
      [
        ...[
          "run",
          "--frozen",
          "--no-build",
          "--quiet",
          "--project",
          remote ? VOICE_PROJECT : project,
        ],
        ...["python", join(project, "directed_tts.py"), ...args],
      ],
      { cwd, timeoutMs, notInstalled: NOT_INSTALLED },
    );
  const spoken = lines.map((l) => spokenNumbers(say(l.text)));
  const said = lines.map((l, i) => [l.text, spoken[i]!]);
  const closing = lines.findIndex((l) => l.closing);
  const takes: LineTake[] = [];
  const heard = new Map<string, string>();
  /** Speaks some of the lines again, and rates every take so far. */
  const round = async (n: number, which: readonly number[]) => {
    const batch = which.map((i) => ({
      line: i,
      text: spoken[i]!,
      direction: direction(lines[i]!.mood, lines[i]!.closing),
    }));
    await writeFile(join(cwd, "lines.json"), JSON.stringify(batch));
    if (remote) {
      await modalSay(
        remote,
        cwd,
        { lines: batch, voice, seed, first: n * TAKES, takes: TAKES },
        signal,
      );
      await python(
        ["measure", "lines.json", "takes", String(n * TAKES), String(TAKES)],
        STEP_TIMEOUT_MS,
      );
    } else
      await python(
        [
          ...["say", "lines.json", "takes", voice],
          ...[n * TAKES, TAKES, seed].map(String),
        ],
        SAY_TIMEOUT_MS,
      );
    const made = JSON.parse(
      await readFile(join(cwd, "takes", "takes.json"), "utf8"),
    ) as LineTake[];
    const files = made.map((t) => t.file);
    const words = await listen(exec, cwd, "takes", files, whisperModel);
    for (const [file, text] of words) heard.set(file, text);
    takes.push(...made);
    return pickTakes(said, takes, heard, closing);
  };
  let picks = await round(0, [...lines.keys()]);
  for (let n = 1; n <= RETAKES; n += 1) {
    const weak = [...picks.keys()].filter((i) => picks[i]!.distance > FAR);
    if (weak.length === 0) break;
    picks = await round(n, weak);
  }
  const pauses = pausesAfter(lines);
  await writeFile(
    join(cwd, "picks.json"),
    JSON.stringify(
      picks.map((p, i) => ({ file: p.take.file, pauseMs: pauses[i] })),
    ),
  );
  await python(["join", "picks.json", "takes", output], STEP_TIMEOUT_MS);
}
