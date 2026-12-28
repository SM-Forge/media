import { z } from "zod";
import { AvatarLook } from "./avatar.js";
import { BrandKit } from "./channel.js";
import { Id } from "./common.js";
import { FilmBreak, FilmChecks } from "./film-checks.js";
import { StoryboardPlan } from "./plan.js";
import { ScriptOutput } from "./steps.js";
import { HeardSound } from "./sounds.js";
import { Visual } from "./visuals.js";
import { VoiceOutput } from "./voice.js";

/** TRD §8: what every final MP4 must be. */
export const FINAL_SPEC = {
  width: 1080,
  height: 1920,
  fps: "30/1",
  videoCodec: "h264",
  pixelFormat: "yuv420p",
  colorSpace: "bt709",
  audioCodec: "aac",
  sampleRate: 48_000,
  channels: 2,
  integratedLufs: -14,
  lufsTolerance: 1,
  maxTruePeakDb: -1,
  minDurationMs: 30_000,
  maxDurationMs: 90_000,
} as const;

/**
 * TRD §7 `final`: what the preview composed (ADR-M10), so the worker
 * composes the very same Storyboard with the scene library, then renders it.
 */
export const FinalInput = z.strictObject({
  plan: StoryboardPlan,
  script: ScriptOutput,
  voice: VoiceOutput,
  brandKit: BrandKit,
  /** The channel's avatar, for avatar scenes (FR-AV-1, V11-02c). */
  avatar: AvatarLook.nullable().default(null),
  /** The avatar is on screen for the whole video (V11-02e). */
  presenter: z.boolean().default(false),
  /** The research's pictures, clips and pages the scenes may show (V12-25). */
  visuals: z.array(Visual).default([]),
  /** The preview's sound effects, as they play (FR-SD-1). */
  sounds: z.array(HeardSound).default([]),
  zone: z.strictObject({
    top: z.number().int().min(0),
    bottom: z.number().int().min(0),
    left: z.number().int().min(0),
    right: z.number().int().min(0),
  }),
  /** The Studio that asks knows `FinalOutput.checks` (V12-46). */
  check: z.boolean().default(false),
  /**
   * V12-59: whether the owner asked for this final, so that all its pictures
   * are drawn again; false: only what changed. Absent (an older Studio): what
   * changed, or all when nothing did.
   */
  redraw: z.boolean().optional(),
  /**
   * V14-7: the worker measures whether the film is broken, and says which
   * findings are faults. Set when the job starts; absent before.
   */
  measure: z.literal(true).optional(),
});
export type FinalInput = z.infer<typeof FinalInput>;

/** PRD FR-RD-2: the MP4, with the measurements TRD §8 holds it to. */
export const FinalOutput = z
  .strictObject({
    videoAssetId: Id,
    durationMs: z.number().int().positive(),
    integratedLufs: z.number(),
    truePeakDb: z.number(),
    /** What a viewer would notice (FR-RD-4); absent in a film from before V12-46. */
    checks: FilmChecks.optional(),
    /** Whether the file is broken (V14-7): empty when it is whole, absent when it was not measured. */
    broken: z.array(FilmBreak).max(40).optional(),
  })
  .superRefine((v, ctx) => {
    const s = FINAL_SPEC;
    if (Math.abs(v.integratedLufs - s.integratedLufs) > s.lufsTolerance)
      ctx.addIssue({
        code: "custom",
        path: ["integratedLufs"],
        message: `the video is at ${v.integratedLufs} LUFS; the target is ${s.integratedLufs} ±${s.lufsTolerance}`,
      });
    if (v.truePeakDb > s.maxTruePeakDb)
      ctx.addIssue({
        code: "custom",
        path: ["truePeakDb"],
        message: `the true peak is ${v.truePeakDb} dBTP; at most ${s.maxTruePeakDb}`,
      });
    if (v.durationMs < s.minDurationMs || v.durationMs > s.maxDurationMs)
      ctx.addIssue({
        code: "custom",
        path: ["durationMs"],
        message: `the video lasts ${(v.durationMs / 1000).toFixed(1)} s; TRD §8 allows ${s.minDurationMs / 1000}–${s.maxDurationMs / 1000} s`,
      });
  });
export type FinalOutput = z.infer<typeof FinalOutput>;
