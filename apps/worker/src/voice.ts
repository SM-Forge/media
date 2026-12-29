import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withSignal } from "@media/agents";
import {
  takeIssues,
  VoiceInput,
  VoiceOutput,
  VoiceTestInput,
  type ClaimedJob,
  type CompleteRequest,
} from "@media/schema";
import { checkVoice } from "./audio/kokoro.js";
import { measureTake, type TakeMeasure } from "./audio/measure.js";
import {
  beatPoints,
  insertBeats,
  shiftWords,
  wordsPerMinute,
} from "./audio/pace.js";
import { lipSync, restInPauses } from "./audio/rhubarb.js";
import { alignToScript, outOfSilences, transcribe } from "./audio/words.js";
import { JobFailure, validInput, type JobContext } from "./handlers.js";
import {
  SPEECH_FILE,
  speakTake,
  TAKE_FILE,
  wordCount,
  whisperModelOf,
  type SpokenMeasure,
  type VoiceTools,
} from "./speak.js";

/**
 * The `voice` job (TRD §7, PRD FR-VO-1, FR-VO-2, FR-VO-5): the channel's
 * voice reads the approved script (`speakTake`); section changes get a longer
 * beat; whisper.cpp gives the word timings, spelled as in the script; for a
 * channel with an avatar, Rhubarb gives the mouth shapes. A take that misses
 * the targets fails as invalid output before anything is uploaded.
 */
export function voiceHandler(shared: VoiceTools) {
  return async (job: ClaimedJob, ctx: JobContext): Promise<CompleteRequest> => {
    const tools = { ...shared, exec: withSignal(shared.exec, ctx.signal) };
    const input = validInput(VoiceInput.safeParse(job.input), "voice");
    const speaker = checkVoice(
      input.voice,
      input.language,
      ctx.runtime,
      !!tools.modalVoice,
    );
    const whisperModel = whisperModelOf(tools);

    const cwd = ctx.workdir;
    // A directed voice's own pauses mark the sections (FR-VO-10).
    const sections = speaker.kind === "directed" ? [] : (input.beats ?? []);
    const spoken = await speakTake(tools, ctx, speaker, {
      ...input,
      beats: sections.length,
    });
    let measure: TakeMeasure = spoken;
    ctx.report({ phase: "timing" });
    const heard = await transcribe(tools.exec, cwd, TAKE_FILE, {
      model: whisperModel,
      language: input.language,
    });
    let words = alignToScript(heard, input.text, measure.durationMs);
    // V1-29a: a beat before each section, where the take pauses already.
    const beats = beatPoints(words, sections, measure.silences);
    if (beats.length > 0) {
      await insertBeats(tools.exec, cwd, TAKE_FILE, "beats.wav", beats);
      await rename(join(cwd, "beats.wav"), join(cwd, TAKE_FILE));
      words = shiftWords(words, beats);
      measure = await measureTake(tools.exec, cwd, TAKE_FILE);
    }
    words = outOfSilences(words, measure.silences);
    // FR-AV-1 (V11-02b): the avatar's mouth shapes, only for a channel with one.
    if (input.lipSync) ctx.report({ phase: "mouth" });
    const mouthCues = input.lipSync
      ? restInPauses(
          (await lipSync(tools.exec, cwd, TAKE_FILE)).flatMap((c) =>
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
      ...asked(spoken),
      wordsPerMinute: Math.round(
        wordsPerMinute(wordCount(input.text), measure.durationMs),
      ),
      words,
      ...(mouthCues ? { mouthCues } : {}),
    };
    const checked = VoiceOutput.safeParse({
      ...candidate,
      audioAssetId: randomUUID(),
    });
    refuse(checked.error?.issues ?? []);

    ctx.report({ phase: "uploading" });
    const assetId = await uploadWav(job, ctx, TAKE_FILE);
    return {
      output: { audioAssetId: assetId, ...candidate },
      assetIds: [assetId],
    };
  };
}

/**
 * The `voice_test` job (FR-VO-7): a short text for the Voice Lab, polished as
 * a video's voice is, with no word timings. It hands back the speech too, so
 * the next take can reuse it when only the tone changes.
 */
export function voiceTestHandler(shared: VoiceTools) {
  return async (job: ClaimedJob, ctx: JobContext): Promise<CompleteRequest> => {
    const tools = { ...shared, exec: withSignal(shared.exec, ctx.signal) };
    const input = validInput(VoiceTestInput.safeParse(job.input), "voice test");
    const speaker = checkVoice(
      input.voice,
      input.language,
      ctx.runtime,
      !!tools.modalVoice,
    );
    const kept = input.speechAssetId;
    if (kept)
      await writeFile(
        join(ctx.workdir, SPEECH_FILE),
        await ctx.studio.download(await ctx.studio.assetUrl(kept)),
      );
    const measure = await speakTake(tools, ctx, speaker, {
      ...input,
      spoken: kept !== null,
    });
    const candidate = {
      durationMs: measure.durationMs,
      integratedLufs: Math.round(measure.integratedLufs * 10) / 10,
      longestGapMs: measure.longestGapMs,
      ...asked(measure),
      wordsPerMinute: Math.round(
        wordsPerMinute(wordCount(input.text), measure.durationMs),
      ),
    };
    refuse(takeIssues(candidate));
    ctx.report({ phase: "uploading" });
    const audioAssetId = await uploadWav(job, ctx, TAKE_FILE);
    const speechAssetId = kept ?? (await uploadWav(job, ctx, SPEECH_FILE));
    return {
      output: { ...candidate, audioAssetId, speechAssetId },
      assetIds: [...new Set([audioAssetId, ...(kept ? [] : [speechAssetId])])],
    };
  };
}

const asked = ({ askedGapMs }: SpokenMeasure) =>
  askedGapMs === undefined ? {} : { askedGapMs };

function refuse(issues: readonly { message: string }[]): void {
  if (issues.length > 0)
    throw new JobFailure(
      "invalid_output",
      issues.map((i) => i.message).join("; "),
    );
}

/** Uploads a WAV of the job's folder; answers its asset id. */
async function uploadWav(
  job: ClaimedJob,
  ctx: JobContext,
  file: string,
): Promise<string> {
  const bytes = await readFile(join(ctx.workdir, file));
  const { assetId, uploadUrl } = await ctx.studio.createAsset({
    kind: "voice_take",
    bytes: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    mime: "audio/wav",
    jobId: job.id,
  });
  await ctx.studio.upload(uploadUrl, new Uint8Array(bytes), "audio/wav");
  return assetId;
}
