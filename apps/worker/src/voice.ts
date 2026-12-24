import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { withSignal, type Exec } from "@media/agents";
import {
  VoiceInput,
  VoiceOutput,
  type ClaimedJob,
  type CompleteRequest,
} from "@media/schema";
import {
  atempo,
  cloneConvert,
  cloneReference,
  cloneSpeak,
  NATIVE_BASE_VOICE,
  respell,
  toWav,
} from "./audio/chatterbox.js";
import { checkVoice, kokoro, type Speaker } from "./audio/kokoro.js";
import { measureTake, type TakeMeasure } from "./audio/measure.js";
import {
  BEAT_ADD_MS,
  beatPoints,
  fitSpeed,
  insertBeats,
  shiftWords,
  wordsPerMinute,
} from "./audio/pace.js";
import { polish } from "./audio/polish.js";
import { lipSync, restInPauses } from "./audio/rhubarb.js";
import { alignToScript, transcribe } from "./audio/words.js";
import { JobFailure, type JobContext } from "./handlers.js";

export interface VoiceTools {
  exec: Exec;
  /** WHISPER_MODEL: the whisper.cpp model file (`ggml-small.bin`, T4). */
  whisperModel: string | undefined;
  /** The uv project of the TTS engines; the worker's own by default. */
  voiceProject?: string;
  /** The uv project of the owner's clone (Chatterbox); the worker's own by default. */
  cloneProject?: string;
}

/** One sentence per line: Kokoro then writes one part per sentence for the voice conversion. */
export function sentenceLines(text: string): string {
  return text
    .trim()
    .split(/(?<=[.!?:])\s+/)
    .filter(Boolean)
    .join("\n");
}

/**
 * The `voice` job (TRD §7, PRD FR-VO-1, FR-VO-2, FR-VO-5): a stock Kokoro
 * voice reads the approved script, again at a fitted speed when the take
 * misses the channel's pace. The owner's clone (ADR-M7, V1-27b) reads it
 * with Chatterbox instead: in English by default a native Kokoro voice
 * given the owner's timbre (FR-VO-4), otherwise a direct clone, with French
 * tech words respelled (FR-VO-3); its tempo is then fitted to the pace.
 * The polish chain cuts the gaps and normalises
 * the loudness; section changes get a longer beat; whisper.cpp gives the word timings, spelled as in
 * the script; for a channel with an avatar, Rhubarb gives the mouth shapes.
 * A take that misses the targets fails as invalid output before anything is
 * uploaded.
 */
export function voiceHandler(shared: VoiceTools) {
  return async (job: ClaimedJob, ctx: JobContext): Promise<CompleteRequest> => {
    const tools = { ...shared, exec: withSignal(shared.exec, ctx.signal) };
    const parsed = VoiceInput.safeParse(job.input);
    if (!parsed.success)
      throw new JobFailure(
        "error",
        `invalid voice input: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
      );
    const input = parsed.data;
    const speaker = checkVoice(input.voice, input.language, ctx.runtime);
    if (!tools.whisperModel)
      throw new JobFailure("error", "WHISPER_MODEL is not set on this worker");

    const cwd = ctx.workdir;
    await writeFile(join(cwd, "narration.txt"), input.text, "utf8");
    const wordCount = input.text.split(/\s+/).filter(Boolean).length;
    // V1-29a: the speed that brings a take to the channel's pace, if it misses it.
    const fit = (m: TakeMeasure, speed: number) =>
      input.pace
        ? fitSpeed(
            speed,
            {
              words: wordCount,
              durationMs: m.durationMs,
              pauseMs: m.silences.reduce(
                (sum, x) => sum + x.endMs - x.startMs,
                0,
              ),
              beatMs: (input.beats?.length ?? 0) * BEAT_ADD_MS,
            },
            input.pace,
          )
        : undefined;
    const polished = async (raw: string) => {
      ctx.report({ phase: "polishing" });
      await polish(tools.exec, cwd, raw, "take.wav");
      return measureTake(tools.exec, cwd, "take.wav");
    };

    /** A stock voice, spoken again at a fitted speed when it misses the pace. */
    const library = async (voice: string, parts?: string) => {
      if (parts) {
        await writeFile(
          join(cwd, "sentences.txt"),
          sentenceLines(input.text),
          "utf8",
        );
      }
      const speak = async (speed: number) => {
        ctx.report({ phase: "speaking" });
        if (parts) {
          await rm(join(cwd, parts), { recursive: true, force: true });
          await mkdir(join(cwd, parts));
        }
        await kokoro(tools.exec, cwd, {
          textFile: join(cwd, parts ? "sentences.txt" : "narration.txt"),
          voice,
          output: join(cwd, "raw.wav"),
          speed,
          ...(parts ? { parts } : {}),
          project: tools.voiceProject,
        });
        return polished("raw.wav");
      };
      const first = await speak(1);
      const speed = fit(first, 1);
      return speed === undefined ? first : speak(speed);
    };

    /** The owner's clone, from a reference clip of their samples, then its tempo fitted. */
    const cloned = async (speaker: Extract<Speaker, { kind: "clone" }>) => {
      ctx.report({ phase: "cloning" });
      const samples: string[] = [];
      for (const [k, assetId] of speaker.sampleAssetIds.entries()) {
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
      if (speaker.delivery === "native") {
        await library(NATIVE_BASE_VOICE, "parts");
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
          output: "raw.wav",
          project,
        });
      } else {
        await writeFile(
          join(cwd, "clone.txt"),
          respell(input.text, input.language),
          "utf8",
        );
        ctx.report({ phase: "speaking" });
        await cloneSpeak(tools.exec, cwd, {
          language: input.language,
          textFile: "clone.txt",
          reference: "ref.wav",
          output: "raw.wav",
          project,
        });
      }
      const first = await polished("raw.wav");
      const factor = fit(first, 1);
      if (factor === undefined) return first;
      await atempo(tools.exec, cwd, "raw.wav", "paced.wav", factor);
      return polished("paced.wav");
    };

    let measure =
      speaker.kind === "library"
        ? await library(speaker.voice)
        : await cloned(speaker);
    ctx.report({ phase: "timing" });
    const heard = await transcribe(tools.exec, cwd, "take.wav", {
      model: tools.whisperModel,
      language: input.language,
    });
    let words = alignToScript(heard, input.text, measure.durationMs);
    // V1-29a: a beat before each section, where the take pauses already.
    const beats = beatPoints(words, input.beats ?? [], measure.silences);
    if (beats.length > 0) {
      await insertBeats(tools.exec, cwd, "take.wav", "beats.wav", beats);
      await rename(join(cwd, "beats.wav"), join(cwd, "take.wav"));
      words = shiftWords(words, beats);
      measure = await measureTake(tools.exec, cwd, "take.wav");
    }
    // FR-AV-1 (V11-02b): the avatar's mouth shapes, only for a channel with one.
    if (input.lipSync) ctx.report({ phase: "mouth" });
    const mouthCues = input.lipSync
      ? restInPauses(
          (await lipSync(tools.exec, cwd, "take.wav")).flatMap((c) =>
            c.startMs < measure.durationMs
              ? [{ ...c, endMs: Math.min(c.endMs, measure.durationMs) }]
              : [],
          ),
          measure.silences,
        )
      : undefined;
    const candidate = {
      durationMs: measure.durationMs,
      integratedLufs: Math.round(measure.integratedLufs * 10) / 10,
      longestGapMs: measure.longestGapMs,
      wordsPerMinute: Math.round(wordsPerMinute(wordCount, measure.durationMs)),
      words,
      ...(mouthCues ? { mouthCues } : {}),
    };
    const checked = VoiceOutput.safeParse({
      ...candidate,
      audioAssetId: randomUUID(),
    });
    if (!checked.success)
      throw new JobFailure(
        "invalid_output",
        checked.error.issues.map((i) => i.message).join("; "),
      );

    ctx.report({ phase: "uploading" });
    const bytes = await readFile(join(cwd, "take.wav"));
    const { assetId, uploadUrl } = await ctx.studio.createAsset({
      kind: "voice_take",
      bytes: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      mime: "audio/wav",
      jobId: job.id,
    });
    await ctx.studio.upload(uploadUrl, new Uint8Array(bytes), "audio/wav");
    return {
      output: { audioAssetId: assetId, ...candidate },
      assetIds: [assetId],
    };
  };
}
