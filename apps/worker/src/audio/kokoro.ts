import { fileURLToPath } from "node:url";
import { join } from "node:path";
import type { Exec } from "@media/agents";
import {
  libraryVoice,
  speakingOf,
  type CloneDelivery,
  type Language,
  type VoiceConfig,
} from "@media/schema";
import { JobFailure, LastingFailure } from "../handlers.js";
import { runTool } from "./tools.js";

/** The pinned uv project of the library voices (ADR-M7), shipped with the worker. */
export const VOICE_PROJECT = fileURLToPath(
  new URL("../../voice/", import.meta.url),
);
/** Kokoro generates 60 s of audio in ≈ 5 s on `macos-gpu` and ≈ 18 s on `linux-cpu` (T1a); the first run also loads the model. */
const TTS_TIMEOUT_MS = 5 * 60 * 1000;

/** Kokoro's voice names start with their language code: `af_heart` is American English, `ff_siwis` French. */
const KOKORO_LANGUAGES: Record<string, Language> = {
  a: "en",
  b: "en",
  f: "fr",
};

/** The language a Kokoro voice speaks, or undefined for a voice of another language. */
export function kokoroLanguage(voice: string): Language | undefined {
  return /^[a-z][fm]_[a-z0-9]+$/.test(voice)
    ? KOKORO_LANGUAGES[voice[0]!]
    : undefined;
}

/**
 * Speaks `textFile` with a stock Kokoro voice into `output` (24 kHz WAV), at
 * `speed` (1: Kokoro's own). With `parts`, each line of the text is also
 * written to that folder as `NN.wav` (the clone's voice conversion reads them).
 */
export async function kokoro(
  exec: Exec,
  cwd: string,
  {
    textFile,
    voice,
    output,
    speed = 1,
    parts,
    project = VOICE_PROJECT,
  }: {
    textFile: string;
    voice: string;
    output: string;
    speed?: number;
    parts?: string;
    project?: string;
  },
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
      join(project, "kokoro_tts.py"),
      textFile,
      voice,
      output,
      speed.toFixed(2),
      ...(parts ? [parts] : []),
    ],
    { cwd, timeoutMs: TTS_TIMEOUT_MS },
  );
}

/** Who speaks the take: a stock Kokoro voice, a directed voice (V12-21), or the owner's clone (ADR-M7). */
export type Speaker =
  | { kind: "library"; voice: string }
  | { kind: "directed"; voice: string }
  | {
      kind: "clone";
      delivery: CloneDelivery;
      /** The samples to take the reference clip from: all, or the owner's pick (FR-VO-7). */
      sampleAssetIds: string[];
    };

/**
 * Refuses a voice this worker cannot speak, before any work (FR-VO-1). The
 * clone needs a Mac. Aiden can also run remotely (ADR-M31); `delivery` matters in English
 * only (FR-VO-4), French is always the direct clone (FR-VO-3).
 */
export function checkVoice(
  voice: VoiceConfig,
  language: Language,
  runtime = "macos-gpu",
  remoteAiden = false,
): Speaker {
  if (voice.source === "clone") {
    if (voice.engine !== "chatterbox")
      throw new JobFailure(
        "error",
        `the clone engine ${voice.engine} is not available; cloned voices use chatterbox (ADR-M7)`,
      );
    if (runtime !== "macos-gpu")
      throw new JobFailure(
        "error",
        "Cloned voices speak on the Mac only. Choose a library voice.",
      );
    return {
      kind: "clone",
      delivery: speakingOf(voice, language) === "native" ? "native" : "clone",
      sampleAssetIds: voice.settings?.reference
        ? [voice.settings.reference]
        : voice.sampleAssetIds,
    };
  }
  if (voice.engine === "qwen3") {
    const known = libraryVoice(voice.voice);
    if (known?.engine !== "qwen3")
      throw new JobFailure("error", `${voice.voice} is not a directed voice`);
    if (known.language !== language)
      throw new JobFailure(
        "error",
        `the voice ${voice.voice} speaks ${known.language}; the channel writes ${language}`,
      );
    if (runtime !== "macos-gpu" && !(remoteAiden && voice.voice === "aiden"))
      throw new LastingFailure(
        "worker_setup",
        `the voice ${voice.voice} runs on macos-gpu only (ADR-M7); this worker is ${runtime}`,
      );
    return { kind: "directed", voice: voice.voice };
  }
  if (voice.engine !== "kokoro")
    throw new JobFailure(
      "error",
      `the voice engine ${voice.engine} is not available; library voices use kokoro or qwen3 (ADR-M7)`,
    );
  const speaks = kokoroLanguage(voice.voice);
  if (speaks === undefined)
    throw new JobFailure(
      "error",
      `${voice.voice} is not a Kokoro voice in English or French`,
    );
  if (speaks !== language)
    throw new JobFailure(
      "error",
      `the voice ${voice.voice} speaks ${speaks}; the channel writes ${language}`,
    );
  return { kind: "library", voice: voice.voice };
}
