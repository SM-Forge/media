import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Exec } from "@media/agents";
import {
  VoiceInput,
  VoiceOutput,
  type ClaimedJob,
  type CompleteRequest,
} from "@media/schema";
import { checkVoice, kokoro } from "./audio/kokoro.js";
import { measureTake } from "./audio/measure.js";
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
}

/**
 * The `voice` job (TRD §7, PRD FR-VO-1, FR-VO-2, FR-VO-5): a stock Kokoro
 * voice reads the approved script, again at a fitted speed when the take
 * misses the channel's pace; the polish chain cuts the gaps and normalises
 * the loudness; section changes get a longer beat; whisper.cpp gives the word timings, spelled as in
 * the script; for a channel with an avatar, Rhubarb gives the mouth shapes.
 * A take that misses the targets fails as invalid output before anything is
 * uploaded.
 */
export function voiceHandler(tools: VoiceTools) {
  return async (job: ClaimedJob, ctx: JobContext): Promise<CompleteRequest> => {
    const parsed = VoiceInput.safeParse(job.input);
    if (!parsed.success)
      throw new JobFailure(
        "error",
        `invalid voice input: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
      );
    const input = parsed.data;
    const voice = checkVoice(input.voice, input.language);
    if (!tools.whisperModel)
      throw new JobFailure("error", "WHISPER_MODEL is not set on this worker");

    const cwd = ctx.workdir;
    await writeFile(join(cwd, "narration.txt"), input.text, "utf8");
    const speak = async (speed: number) => {
      await kokoro(tools.exec, cwd, {
        textFile: join(cwd, "narration.txt"),
        voice,
        output: join(cwd, "raw.wav"),
        speed,
        project: tools.voiceProject,
      });
      await polish(tools.exec, cwd, "raw.wav", "take.wav");
      return measureTake(tools.exec, cwd, "take.wav");
    };
    // V1-29a: the take keeps the channel's pace; one more try at a fitted speed.
    const wordCount = input.text.split(/\s+/).filter(Boolean).length;
    let measure = await speak(1);
    const speed = input.pace
      ? fitSpeed(
          1,
          {
            words: wordCount,
            durationMs: measure.durationMs,
            pauseMs: measure.silences.reduce(
              (sum, x) => sum + x.endMs - x.startMs,
              0,
            ),
            beatMs: (input.beats?.length ?? 0) * BEAT_ADD_MS,
          },
          input.pace,
        )
      : undefined;
    if (speed !== undefined) measure = await speak(speed);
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
