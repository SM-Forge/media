import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Exec } from "@media/agents";
import type { Pause, SpokenLine } from "@media/schema";
import { JobFailure } from "../handlers.js";
import { runTool } from "./tools.js";
import { whisperWords } from "./words.js";

/**
 * The pinned uv project of the directed library voice (ADR-M7, V12-21):
 * Qwen3-TTS CustomVoice on MLX, `macos-gpu` only, shipped with the worker.
 */
export const DIRECTED_PROJECT = fileURLToPath(
  new URL("../../directed/", import.meta.url),
);
/** A 60 s script takes about 3 min with four takes a line (V12-21); a long one, more. */
const SAY_TIMEOUT_MS = 30 * 60 * 1000;
const STEP_TIMEOUT_MS = 5 * 60 * 1000;
/** What `directed_tts.py` exits with when its model was never fetched. */
const NOT_INSTALLED = 3;

/** How many times each line is spoken: the engine varies, and one of four is right and calm. */
export const TAKES = 4;
/** The tempo of the take the owner approved, and how far the pace may move it. */
export const DIRECTED_TEMPO = { own: 1.1, min: 1, max: 1.2 } as const;

/** The silence after a line, in ms before the tempo; measured on the take the owner approved. */
export const PAUSE_MS: Readonly<Record<Pause, number>> = {
  quick: 120,
  normal: 260,
  long: 420,
  hold: 950,
};
/** Nobody pauses twice for the same time: equal pauses were heard as "too steady" (V12-21). */
const PAUSE_SWAY = [1, 0.86, 1.12, 0.94, 1.07, 0.8];

/** The silence after each line; none after the last. */
export function pausesAfter(lines: readonly SpokenLine[]): number[] {
  return lines.map((l, i) =>
    i === lines.length - 1
      ? 0
      : Math.round(PAUSE_MS[l.pause] * PAUSE_SWAY[i % PAUSE_SWAY.length]!),
  );
}

/** What a line's quiet edges add to a pause when it is measured at −40 dB. */
const EDGES_MS = 150;
/** The longest silence to expect in the take at `tempo`, because the script asked for it. */
export function askedGapMs(lines: readonly SpokenLine[], tempo: number) {
  return Math.round(Math.max(0, ...pausesAfter(lines)) / tempo) + EDGES_MS;
}
/** The time the held silences take, which is not slow speech. */
export function heldMs(lines: readonly SpokenLine[], tempo: number): number {
  return pausesAfter(lines).reduce(
    (sum, ms, i) =>
      lines[i]!.pause === "hold" ? sum + (ms - PAUSE_MS.normal) / tempo : sum,
    0,
  );
}

/**
 * What every line is told, before its own mood. The owner's words on the first
 * take: "too expressive … it feels like an AI doing too much human".
 */
export const BASE_DIRECTION =
  "A real person telling a friend a true story. Natural, conversational and confident, at a lively pace. Never shouting, never theatrical.";

export function direction(mood: string | null): string {
  if (!mood) return BASE_DIRECTION;
  const text = mood.trim().replace(/[.\s]+$/, "");
  return `${BASE_DIRECTION} ${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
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

/**
 * How far a take is from the voice the owner approved (V12-21): its register
 * near the voice's usual one, no peak that sounds like a shout, a range of 7
 * to 10.5 semitones (flat below, acted above), and no dragging.
 */
function distance(t: LineTake, usualHz: number): number {
  if (t.medianHz <= 0) return Infinity;
  return (
    Math.abs(semitones(t.medianHz, usualHz)) * 1.2 +
    Math.max(0, semitones(t.topHz, usualHz) - 7) * 1.5 +
    Math.max(0, 7 - t.rangeSt) * 0.5 +
    Math.max(0, t.rangeSt - 10.5) * 0.7 +
    t.seconds * 0.9
  );
}

/** Takes this close to the best-understood one count as right too: whisper mishears a little. */
const ACCURACY_MARGIN = 0.03;

/**
 * One take for each line: among the takes that say the right words, the
 * calmest and most even one. `heard` is what whisper.cpp heard in each file;
 * `said` holds the spellings a line may be heard as.
 */
export function pickTakes(
  said: readonly (readonly string[])[],
  takes: readonly LineTake[],
  heard: ReadonlyMap<string, string>,
): LineTake[] {
  const voiced = takes
    .map((t) => t.medianHz)
    .filter((hz) => hz > 0)
    .sort((a, b) => a - b);
  const usualHz = voiced[Math.floor(voiced.length / 2)] ?? 1;
  return said.map((spellings, line) => {
    const own = takes
      .filter((t) => t.line === line)
      .map((take) => ({
        take,
        accuracy: Math.max(
          ...spellings.map((s) => sameWords(s, heard.get(take.file) ?? "")),
        ),
        distance: distance(take, usualHz),
      }));
    const best = Math.max(...own.map((t) => t.accuracy));
    const right = own
      .filter((t) => t.accuracy >= best - ACCURACY_MARGIN)
      .sort((a, b) => a.distance - b.distance)[0];
    if (!right)
      throw new JobFailure("error", `the voice has no take of line ${line}`);
    return right.take;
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
 * {@link TAKES} times with its mood, then the best take of each, joined.
 * `say` is the text the engine reads (the owner's spellings in, FR-VO-7).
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
  }: {
    lines: readonly SpokenLine[];
    say: (text: string) => string;
    voice: string;
    output: string;
    whisperModel: string;
    seed: number;
    project?: string | undefined;
  },
): Promise<void> {
  const python = (args: string[], timeoutMs: number) =>
    runTool(
      exec,
      "uv",
      [
        ...["run", "--frozen", "--no-build", "--quiet", "--project", project],
        ...["python", join(project, "directed_tts.py"), ...args],
      ],
      { cwd, timeoutMs, notInstalled: NOT_INSTALLED },
    );
  const spoken = lines.map((l) => say(l.text));
  await writeFile(
    join(cwd, "lines.json"),
    JSON.stringify(
      lines.map((l, i) => ({
        text: spoken[i],
        direction: direction(l.mood),
      })),
    ),
  );
  await python(
    ["say", "lines.json", "takes", voice, String(TAKES), String(seed)],
    SAY_TIMEOUT_MS,
  );
  const takes = JSON.parse(
    await readFile(join(cwd, "takes", "takes.json"), "utf8"),
  ) as LineTake[];
  const heard = await listen(
    exec,
    cwd,
    "takes",
    takes.map((t) => t.file),
    whisperModel,
  );
  const picks = pickTakes(
    lines.map((l, i) => [l.text, spoken[i]!]),
    takes,
    heard,
  );
  const pauses = pausesAfter(lines);
  await writeFile(
    join(cwd, "picks.json"),
    JSON.stringify(picks.map((t, i) => ({ file: t.file, pauseMs: pauses[i] }))),
  );
  await python(["join", "picks.json", "takes", output], STEP_TIMEOUT_MS);
}
