import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  DIRECTED_TEMPO,
  DEFAULT_VOICE_SETTINGS,
  speechLines,
  VOICE_TARGETS,
  type Language,
  type Pace,
  type SpokenLine,
  type VoiceConfig,
} from "@media/schema";
import type { Exec } from "@media/agents";
import {
  atempo,
  cloneConvert,
  cloneReference,
  cloneSpeak,
  respell,
  sayWords,
  toWav,
} from "./audio/chatterbox.js";
import { askedGapMs, directedSpeak, heldMs } from "./audio/directed.js";
import { kokoro, type Speaker } from "./audio/kokoro.js";
import { measureTake, type TakeMeasure } from "./audio/measure.js";
import { beatAddMs, fitSpeed } from "./audio/pace.js";
import { polish, polishGently, raise } from "./audio/polish.js";
import { JobFailure, LastingFailure, type JobContext } from "./handlers.js";

export interface VoiceTools {
  exec: Exec;
  /** WHISPER_MODEL: the whisper.cpp model file (`ggml-small.bin`, T4). */
  whisperModel: string | undefined;
  /** The uv project of the TTS engines; the worker's own by default. */
  voiceProject?: string;
  /** The uv project of the owner's clone (Chatterbox); the worker's own by default. */
  cloneProject?: string;
  /** The uv project of the directed voice (Qwen3-TTS); the worker's own by default. */
  directedProject?: string;
  modalVoice?: import("./config.js").ModalVoice | undefined;
}

/** The whisper.cpp model, or a failure that says what the worker misses. */
export function whisperModelOf({ whisperModel }: VoiceTools): string {
  if (!whisperModel)
    throw new LastingFailure(
      "worker_setup",
      "WHISPER_MODEL is not set on this worker",
    );
  return whisperModel;
}

/** One sentence per line: Kokoro then writes one part per sentence for the voice conversion. */
export function sentenceLines(text: string): string {
  return text
    .trim()
    .split(/(?<=[.!?:])\s+/)
    .filter(Boolean)
    .join("\n");
}

export const wordCount = (text: string): number =>
  text.split(/\s+/).filter(Boolean).length;

/** The generated speech in the job's folder, before the polish. */
export const SPEECH_FILE = "raw.wav";
/** The polished take. */
export const TAKE_FILE = "take.wav";

const offTarget = ({ integratedLufs }: TakeMeasure): boolean =>
  Math.abs(integratedLufs - VOICE_TARGETS.integratedLufs) >
  VOICE_TARGETS.lufsTolerance;

export interface Lines {
  language: Language;
  text: string;
  voice: VoiceConfig;
  /** The rate to fit the take to when the voice sets no speed (V1-29a). */
  pace?: Pace | undefined;
  /** How many section changes get a longer beat afterwards. */
  beats?: number;
  /** The text in lines with their moods, for a directed voice (FR-VO-10); without them, lines without a mood. */
  lines?: readonly SpokenLine[] | undefined;
  /** The speech is already in `raw.wav`: only polish it (FR-VO-7). */
  spoken?: boolean;
}

/** A take, and the longest pause its script asked for (FR-VO-10). */
export type SpokenMeasure = TakeMeasure & { askedGapMs?: number };

/**
 * Speaks `text` and polishes it into `take.wav` (TRD §7, FR-VO-1, FR-VO-2,
 * FR-VO-7). A stock Kokoro voice reads it, again at a fitted speed when the
 * take misses the pace. The owner's clone (ADR-M7) reads it with Chatterbox:
 * in English by default a native Kokoro voice given the owner's timbre
 * (FR-VO-4), otherwise a direct clone, with French tech words respelled
 * (FR-VO-3); its tempo is then fitted to the pace. A directed voice (V12-21,
 * FR-VO-10) speaks line by line with a mood, and its tempo moves only as far
 * as the pace needs. A voice with its own speed keeps it, whatever the pace.
 */
export async function speakTake(
  tools: VoiceTools,
  ctx: JobContext,
  speaker: Speaker,
  { language, text, voice, pace, beats = 0, lines, spoken = false }: Lines,
): Promise<SpokenMeasure> {
  const cwd = ctx.workdir;
  const settings = voice.settings ?? {};
  const words = settings.words ?? [];
  const spokenText = sayWords(text, words);
  // V1-29a: the speed that brings a take to the channel's pace, if it misses it.
  const fit = (
    m: TakeMeasure,
    speed: number,
    how?: Parameters<typeof fitSpeed>[3],
    held = 0,
  ) =>
    pace && settings.speed === undefined
      ? fitSpeed(
          speed,
          {
            words: wordCount(text),
            durationMs: m.durationMs - held,
            pauseMs:
              m.silences.reduce((sum, x) => sum + x.endMs - x.startMs, 0) -
              held,
            beatMs:
              beats *
              beatAddMs(settings.pauseMs ?? DEFAULT_VOICE_SETTINGS.pauseMs),
          },
          pace,
          how,
        )
      : undefined;
  const polished = async (raw: string) => {
    ctx.report({ phase: "polishing" });
    const chain = speaker.kind === "directed" ? polishGently : polish;
    await chain(tools.exec, cwd, raw, TAKE_FILE, settings);
    let measure = await measureTake(tools.exec, cwd, TAKE_FILE);
    // The limiter takes back some of the gain: twice is enough.
    for (let round = 0; round < 2 && offTarget(measure); round += 1) {
      await raise(tools.exec, cwd, TAKE_FILE, measure.integratedLufs);
      measure = await measureTake(tools.exec, cwd, TAKE_FILE);
    }
    return measure;
  };

  /** A stock voice, spoken again at a fitted speed when it misses the pace. */
  const library = async (name: string, parts?: string) => {
    const textFile = parts ? "sentences.txt" : "narration.txt";
    await writeFile(
      join(cwd, textFile),
      parts ? sentenceLines(spokenText) : spokenText,
      "utf8",
    );
    const speak = async (speed: number) => {
      ctx.report({ phase: "speaking" });
      if (parts) {
        await rm(join(cwd, parts), { recursive: true, force: true });
        await mkdir(join(cwd, parts));
      }
      await kokoro(tools.exec, cwd, {
        textFile: join(cwd, textFile),
        voice: name,
        output: join(cwd, SPEECH_FILE),
        speed,
        ...(parts ? { parts } : {}),
        project: tools.voiceProject,
      });
      return polished(SPEECH_FILE);
    };
    const own = settings.speed ?? 1;
    const first = await speak(own);
    const speed = fit(first, own);
    return speed === undefined ? first : speak(speed);
  };

  /** The owner's clone, from a reference clip of their samples, into `raw.wav`. */
  const clone = async (who: Extract<Speaker, { kind: "clone" }>) => {
    ctx.report({ phase: "cloning" });
    const samples: string[] = [];
    for (const [k, assetId] of who.sampleAssetIds.entries()) {
      const bytes = await ctx.studio.download(
        await ctx.studio.assetUrl(assetId),
      );
      await writeFile(join(cwd, `sample-${k}`), bytes);
      await toWav(tools.exec, cwd, `sample-${k}`, `sample-${k}.wav`);
      samples.push(`sample-${k}.wav`);
    }
    // The clone's script takes bare names in the job folder.
    const project = tools.cloneProject;
    await cloneReference(tools.exec, cwd, {
      samples,
      output: "ref.wav",
      project,
    });
    if (who.delivery === "native") {
      await library(
        settings.baseVoice ?? DEFAULT_VOICE_SETTINGS.baseVoice,
        "parts",
      );
      const parts = (await readdir(join(cwd, "parts"))).filter((f) =>
        /^\d+\.wav$/.test(f),
      );
      if (parts.length === 0)
        throw new JobFailure(
          "error",
          "kokoro wrote no sentence for the voice conversion",
        );
      ctx.report({ phase: "cloning" });
      await cloneConvert(tools.exec, cwd, {
        reference: "ref.wav",
        parts: "parts",
        output: SPEECH_FILE,
        project,
      });
    } else {
      await writeFile(
        join(cwd, "clone.txt"),
        sayWords(text, words, (part) => respell(part, language)),
        "utf8",
      );
      ctx.report({ phase: "speaking" });
      await cloneSpeak(tools.exec, cwd, {
        language,
        textFile: "clone.txt",
        reference: "ref.wav",
        output: SPEECH_FILE,
        settings,
        project,
      });
    }
  };

  if (speaker.kind === "library")
    return spoken ? polished(SPEECH_FILE) : library(speaker.voice);
  // These engines have no speed setting: the tempo changes instead.
  const paced = async (tempo: number) => {
    if (tempo === 1) return polished(SPEECH_FILE);
    await atempo(tools.exec, cwd, SPEECH_FILE, "paced.wav", tempo);
    return polished("paced.wav");
  };
  if (speaker.kind === "directed") {
    const parts = lines ?? speechLines(text);
    if (!spoken) {
      ctx.report({ phase: "speaking" });
      await directedSpeak(tools.exec, cwd, {
        lines: parts,
        say: (part) => sayWords(part, words),
        voice: speaker.voice,
        output: SPEECH_FILE,
        whisperModel: whisperModelOf(tools),
        seed: settings.seed ?? DEFAULT_VOICE_SETTINGS.seed,
        project: tools.directedProject,
        remote: tools.modalVoice,
        signal: ctx.signal,
      });
    }
    const { own, min, max } = DIRECTED_TEMPO;
    let tempo = settings.speed ?? own;
    let take = await paced(tempo);
    const how = { aim: "edge", min, max } as const;
    const next = fit(take, tempo, how, heldMs(parts, tempo));
    if (next !== undefined && next !== tempo) {
      tempo = next;
      take = await paced(tempo);
    }
    return { ...take, askedGapMs: askedGapMs(parts, tempo) };
  }
  if (!spoken) await clone(speaker);
  // Under a native voice, Kokoro has already spoken at the voice's own speed.
  const tempo =
    (speaker.delivery === "clone" ? settings.speed : undefined) ?? 1;
  const first = await paced(tempo);
  const next = fit(first, tempo);
  return next === undefined ? first : paced(next);
}
