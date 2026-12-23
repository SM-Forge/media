import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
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
 * voice reads the approved script; the polish chain cuts the gaps and
 * normalises the loudness; whisper.cpp gives the word timings, spelled as in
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
    await kokoro(tools.exec, cwd, {
      textFile: join(cwd, "narration.txt"),
      voice,
      output: join(cwd, "raw.wav"),
      project: tools.voiceProject,
    });
    await polish(tools.exec, cwd, "raw.wav", "take.wav");
    const measure = await measureTake(tools.exec, cwd, "take.wav");
    const heard = await transcribe(tools.exec, cwd, "take.wav", {
      model: tools.whisperModel,
      language: input.language,
    });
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
      words: alignToScript(heard, input.text, measure.durationMs),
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
