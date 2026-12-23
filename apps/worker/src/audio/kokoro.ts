import { fileURLToPath } from "node:url";
import { join } from "node:path";
import type { Exec } from "@media/agents";
import type { Language } from "@media/schema";
import { JobFailure } from "../handlers.js";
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

/** Speaks `textFile` with a stock Kokoro voice into `output` (24 kHz WAV), at `speed` (1: Kokoro's own). */
export async function kokoro(
  exec: Exec,
  cwd: string,
  {
    textFile,
    voice,
    output,
    speed = 1,
    project = VOICE_PROJECT,
  }: {
    textFile: string;
    voice: string;
    output: string;
    speed?: number;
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
    ],
    { cwd, timeoutMs: TTS_TIMEOUT_MS },
  );
}

/** Refuses a voice this worker cannot speak, before any work (FR-VO-1; the clone comes with V1-27). */
export function checkVoice(
  voice:
    | { source: "library"; engine: string; voice: string }
    | { source: "clone"; engine: string },
  language: Language,
): string {
  if (voice.source === "clone")
    throw new JobFailure(
      "error",
      "cloned voices come with V1-27: set a library voice on the channel",
    );
  if (voice.engine !== "kokoro")
    throw new JobFailure(
      "error",
      `the voice engine ${voice.engine} is not available; library voices use kokoro (ADR-M7)`,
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
  return voice.voice;
}
