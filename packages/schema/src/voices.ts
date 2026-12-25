import { z } from "zod";
import { VoiceConfig } from "./channel.js";
import { Id, Language } from "./common.js";
import { StepFailure } from "./steps.js";
import { Pace, AskedGapMs, takeIssues } from "./voice.js";
import { settingsIssues, voiceIssues } from "./voice-settings.js";

// PRD FR-VO-7, FR-VO-8: named voices with immutable versions, and the test
// takes of the Voice Lab.

export const VoiceName = z.string().trim().min(1).max(60);

export const VoiceVersion = z.strictObject({
  id: Id,
  version: z.number().int().min(1),
  config: VoiceConfig,
  createdAt: z.iso.datetime(),
});
export type VoiceVersion = z.infer<typeof VoiceVersion>;

/** A voice the owner saved: a speaker plus its settings, under a name. */
export const Voice = z.strictObject({
  id: Id,
  name: VoiceName,
  language: Language,
  /** The newest first. */
  versions: z.array(VoiceVersion).min(1),
  /** The channels that speak with it, and the version each one uses. */
  channels: z.array(
    z.strictObject({
      id: Id,
      name: z.string(),
      version: z.number().int().min(1),
    }),
  ),
});
export type Voice = z.infer<typeof Voice>;
export const VoiceList = z.array(Voice);

type InLanguage = { language: Language; voice: VoiceConfig };
const checked =
  (issuesOf: typeof voiceIssues) => (v: InLanguage, ctx: z.RefinementCtx) => {
    for (const issue of issuesOf(v.voice, v.language))
      ctx.addIssue({
        code: "custom",
        path: ["voice", ...issue.path],
        message: issue.message,
      });
  };

export const VoiceCreate = z
  .strictObject({
    name: VoiceName,
    language: Language,
    voice: VoiceConfig,
    /** The test takes made before it had a name: they become this voice's. */
    takeIds: z.array(Id).max(100).default([]),
  })
  .superRefine(checked(voiceIssues));
export type VoiceCreate = z.infer<typeof VoiceCreate>;
/** `POST /api/voices/:id/versions`: the next version; the earlier ones never change. */
export const VoiceVersionCreate = z.strictObject({ voice: VoiceConfig });
export const VoiceRename = z.strictObject({ name: VoiceName });
/** `PUT /api/channels/:id/voice` */
export const VoiceAssign = z.strictObject({ versionId: Id });

/** The voice a video has of its own (FR-VO-11): the settings of a saved version, or an AI voice as it is. */
export const VideoVoice = z.strictObject({
  config: VoiceConfig,
  /** Null for an AI voice, and once a finished video's voice is deleted. */
  versionId: Id.nullable(),
});
export type VideoVoice = z.infer<typeof VideoVoice>;

export const VideoVoiceChoice = z.union([
  z.strictObject({ versionId: Id }),
  /** The id of a library voice. */
  z.strictObject({ libraryVoice: z.string().min(1) }),
]);
export type VideoVoiceChoice = z.infer<typeof VideoVoiceChoice>;
/** `PUT /api/videos/:id/voice`; `null`: the channel's voice. */
export const VideoVoiceUpdate = z.strictObject({
  choice: VideoVoiceChoice.nullable(),
});

export const TEST_TEXT_MAX_LENGTH = 400;
/** `POST /api/voice-takes`: a short text in a voice that need not be saved. */
export const VoiceTakeCreate = z
  .strictObject({
    language: Language,
    text: z.string().trim().min(1).max(TEST_TEXT_MAX_LENGTH),
    voice: VoiceConfig,
    /** The named voice it is tried for. */
    voiceId: Id.nullable().default(null),
  })
  .superRefine(checked(voiceIssues));
export type VoiceTakeCreate = z.infer<typeof VoiceTakeCreate>;

/** What the `voice_test` job gets (TRD §7). */
export const VoiceTestInput = z
  .strictObject({
    language: Language,
    text: z.string().min(1).max(TEST_TEXT_MAX_LENGTH),
    voice: VoiceConfig,
    pace: Pace,
    /** The speech of an earlier take with the same `speechKey`: only the polish is new. */
    speechAssetId: Id.nullable(),
  })
  .superRefine(checked(settingsIssues));
export type VoiceTestInput = z.infer<typeof VoiceTestInput>;

export const VoiceTestOutput = z
  .strictObject({
    audioAssetId: Id,
    /** The speech before the polish, for the next take. */
    speechAssetId: Id,
    durationMs: z.number().int().positive(),
    integratedLufs: z.number(),
    longestGapMs: z.number().int().min(0),
    askedGapMs: AskedGapMs.optional(),
    wordsPerMinute: z.number().int().positive(),
  })
  .superRefine((take, ctx) => {
    for (const issue of takeIssues(take))
      ctx.addIssue({ code: "custom", ...issue });
  });
export type VoiceTestOutput = z.infer<typeof VoiceTestOutput>;

export const VoiceTakeStatus = z.enum(["queued", "running", "done", "failed"]);
export type VoiceTakeStatus = z.infer<typeof VoiceTakeStatus>;

/** A test take. It goes with its audio, after 14 days (TRD §9). */
export const VoiceTake = z.strictObject({
  id: Id,
  voiceId: Id.nullable(),
  language: Language,
  text: z.string(),
  voice: VoiceConfig,
  status: VoiceTakeStatus,
  output: VoiceTestOutput.nullable(),
  failure: StepFailure.nullable(),
  createdAt: z.iso.datetime(),
});
export type VoiceTake = z.infer<typeof VoiceTake>;
export const VoiceTakeList = z.array(VoiceTake);

/** The clone needs 10 s of speech between two pauses (TRD §7): shorter samples cannot hold that. */
export const SAMPLE_MIN_MS = 12_000;
export const SAMPLE_MAX_BYTES = 100 * 1024 * 1024;
/** How a sample sounds, measured when it is added; anything but `clean` weakens the clone. */
export const SampleQuality = z.enum(["clean", "quiet", "clipped", "noisy"]);
export type SampleQuality = z.infer<typeof SampleQuality>;

/** `POST /api/voice-samples`: names an uploaded `voice_sample` asset (FR-VO-6). */
export const VoiceSampleCreate = z.strictObject({
  assetId: Id,
  name: z.string().trim().min(1).max(80),
  durationMs: z.number().int().min(SAMPLE_MIN_MS),
  quality: SampleQuality,
});
export type VoiceSampleCreate = z.infer<typeof VoiceSampleCreate>;

/** A recording of the owner's voice, by its asset. */
export const VoiceSample = z.strictObject({
  id: Id,
  /** Null for a sample from before the Voice Lab, as the two below. */
  name: z.string().nullable(),
  durationMs: z.number().int().positive().nullable(),
  quality: SampleQuality.nullable(),
  createdAt: z.iso.datetime(),
  /** The voices and channels that need it, by name: it cannot be removed. */
  usedBy: z.array(z.string()),
});
export type VoiceSample = z.infer<typeof VoiceSample>;
export const VoiceSampleList = z.array(VoiceSample);
