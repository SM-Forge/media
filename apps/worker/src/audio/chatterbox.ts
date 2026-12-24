import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Exec } from "@media/agents";
import {
  DEFAULT_VOICE_SETTINGS,
  type Language,
  type VoiceSettings,
  type WordSpelling,
} from "@media/schema";
import { runTool } from "./tools.js";

/**
 * The pinned uv project of the owner's cloned voice (ADR-M7), shipped with
 * the worker for `macos-gpu` only. Chatterbox pins its own torch, apart from
 * Kokoro's (T1a finding 5).
 */
export const CLONE_PROJECT = fileURLToPath(
  new URL("../../clone/", import.meta.url),
);
/** A French clone takes ≈ 9 min per 60 s of audio on `macos-gpu` (T1/T2); a long script, more. */
const CLONE_TIMEOUT_MS = 30 * 60 * 1000;
/** The reference clip and the voice conversion take seconds to about 2 min (T1/T2). */
const STEP_TIMEOUT_MS = 10 * 60 * 1000;

async function clone(
  exec: Exec,
  cwd: string,
  project: string,
  args: string[],
  timeoutMs: number,
): Promise<void> {
  await runTool(
    exec,
    "uv",
    [
      "run",
      "--frozen",
      "--no-build",
      "--quiet",
      "--project",
      project,
      "python",
      join(project, "chatterbox_clone.py"),
      ...args,
    ],
    { cwd, timeoutMs },
  );
}

/**
 * The 10 s reference clip, picked from the owner's samples (WAV files in
 * `cwd`). Every file is passed by its bare name in `cwd`: the script refuses
 * a path with a folder part.
 */
export async function cloneReference(
  exec: Exec,
  cwd: string,
  {
    samples,
    output,
    project = CLONE_PROJECT,
  }: { samples: string[]; output: string; project?: string },
): Promise<void> {
  await clone(exec, cwd, project, ["ref", output, ...samples], STEP_TIMEOUT_MS);
}

/**
 * What Chatterbox makes of the Voice Lab's 0–100 settings (FR-VO-7): its
 * exaggeration and its temperature, inside the ranges that stay usable. At 50
 * they are its own defaults, 0.5 and 0.8.
 */
export function cloneDelivery(
  settings: Pick<VoiceSettings, "expressiveness" | "stability" | "seed"> = {},
): { exaggeration: number; temperature: number; seed: number } {
  const s = { ...DEFAULT_VOICE_SETTINGS, ...settings };
  const round = (n: number) => Math.round(n * 1000) / 1000;
  return {
    exaggeration: round(0.2 + s.expressiveness * 0.006),
    temperature: round(1.1 - s.stability * 0.006),
    seed: s.seed,
  };
}

/** A direct clone of `textFile` in the reference's voice (FR-VO-3; FR-VO-4 `clone`). */
export async function cloneSpeak(
  exec: Exec,
  cwd: string,
  {
    language,
    textFile,
    reference,
    output,
    settings,
    project = CLONE_PROJECT,
  }: {
    language: Language;
    textFile: string;
    reference: string;
    output: string;
    settings?: VoiceSettings | undefined;
    project?: string;
  },
): Promise<void> {
  const { exaggeration, temperature, seed } = cloneDelivery(settings);
  await clone(
    exec,
    cwd,
    project,
    [
      "tts",
      language,
      textFile,
      reference,
      output,
      ...[exaggeration, temperature, seed].map(String),
    ],
    CLONE_TIMEOUT_MS,
  );
}

/** Voice conversion: each `NN.wav` stock sentence in `parts` gets the reference's timbre, in order (FR-VO-4 `native`). */
export async function cloneConvert(
  exec: Exec,
  cwd: string,
  {
    reference,
    parts,
    output,
    project = CLONE_PROJECT,
  }: {
    reference: string;
    parts: string;
    output: string;
    project?: string;
  },
): Promise<void> {
  await clone(
    exec,
    cwd,
    project,
    ["vc", reference, output, parts],
    STEP_TIMEOUT_MS,
  );
}

/**
 * T2: Chatterbox Multilingual reads English tech words with French letter
 * sounds. These spellings, checked by ear in T1/T2, make it say them as
 * French developers do. Only the engine reads them; captions keep the
 * script's words.
 */
export const FRENCH_RESPELLINGS: Readonly<Record<string, string>> = {
  git: "guite",
  commit: "comite",
  unstage: "eune-stèdje",
  reset: "rizette",
  head: "hède",
  status: "stateusse",
};

const wholeWords = (alternatives: string, flags: string) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}_])(?:${alternatives})(?![\\p{L}\\p{N}_])`,
    flags,
  );
const RESPELLED = wholeWords(
  `(${Object.keys(FRENCH_RESPELLINGS).join("|")})(s?)`,
  "giu",
);

/** The text the clone engine reads: French tech words respelled; any other language as is. */
export function respell(text: string, language: Language): string {
  if (language !== "fr") return text;
  return text.replace(RESPELLED, (_all, word: string, plural: string) => {
    const spelled = FRENCH_RESPELLINGS[word.toLowerCase()]!;
    const capital = word[0] !== word[0]!.toLowerCase();
    const allCaps = word.length > 1 && word === word.toUpperCase();
    return (
      (capital && !allCaps
        ? spelled[0]!.toUpperCase() + spelled.slice(1)
        : spelled) + plural
    );
  });
}

/**
 * The text with the owner's own spellings in (FR-VO-7), whole words in any
 * case, the longest first. `rest` respells what is between them, so it never
 * touches the owner's words.
 */
export function sayWords(
  text: string,
  words: readonly WordSpelling[],
  rest: (part: string) => string = (part) => part,
): string {
  if (words.length === 0) return rest(text);
  const say = new Map(words.map((w) => [w.word.toLowerCase(), w.say]));
  const known = wholeWords(
    [...say.keys()]
      .sort((a, b) => b.length - a.length)
      .map((w) => w.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&"))
      .join("|"),
    "giu",
  );
  let out = "";
  let from = 0;
  for (const m of text.matchAll(known)) {
    out += rest(text.slice(from, m.index)) + say.get(m[0].toLowerCase())!;
    from = m.index + m[0].length;
  }
  return out + rest(text.slice(from));
}

/** Chatterbox has no speed setting: the take's tempo changes instead, pitch kept (V1-29a for clones). */
export async function atempo(
  exec: Exec,
  cwd: string,
  input: string,
  output: string,
  factor: number,
): Promise<void> {
  await runTool(
    exec,
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      input,
      "-af",
      `atempo=${factor.toFixed(3)}`,
      output,
    ],
    { cwd, timeoutMs: 2 * 60 * 1000 },
  );
}

/** A sample as the reference picker reads it: 24 kHz mono WAV, whatever the upload's format. */
export async function toWav(
  exec: Exec,
  cwd: string,
  input: string,
  output: string,
): Promise<void> {
  await runTool(
    exec,
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      input,
      "-ac",
      "1",
      "-ar",
      "24000",
      "-c:a",
      "pcm_s16le",
      output,
    ],
    { cwd, timeoutMs: 2 * 60 * 1000 },
  );
}
