import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Exec } from "@media/agents";
import type { Language } from "@media/schema";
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

/** The native English voice the owner's timbre goes onto (FR-VO-4; T1/T2, the owner's pick EN-1). */
export const NATIVE_BASE_VOICE = "am_michael";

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

/** A direct clone of `textFile` in the reference's voice (FR-VO-3; FR-VO-4 `clone`). */
export async function cloneSpeak(
  exec: Exec,
  cwd: string,
  {
    language,
    textFile,
    reference,
    output,
    project = CLONE_PROJECT,
  }: {
    language: Language;
    textFile: string;
    reference: string;
    output: string;
    project?: string;
  },
): Promise<void> {
  await clone(
    exec,
    cwd,
    project,
    ["tts", language, textFile, reference, output],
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

const RESPELLED = new RegExp(
  `(?<![\\p{L}\\p{N}_])(${Object.keys(FRENCH_RESPELLINGS).join("|")})(s?)(?![\\p{L}\\p{N}_])`,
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
