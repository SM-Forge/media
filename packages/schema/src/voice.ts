import { z } from "zod";
import { VoiceConfig } from "./channel.js";
import { Id, Language } from "./common.js";
import type { ScriptOutput } from "./steps.js";
import { CaptionWord } from "./storyboard.js";

/**
 * PRD FR-VO-2: what the polish chain must reach. Gaps are silences between
 * words, measured on the polished audio; the integrated loudness is
 * measured with EBU R128.
 */
export const VOICE_TARGETS = {
  integratedLufs: -14,
  lufsTolerance: 1,
  maxGapMs: 400,
} as const;

/** TRD §7: the voice job reads the approved script with the channel's voice. */
export const VoiceInput = z.strictObject({
  language: Language,
  /** The narration: the script's sections in order, the chosen hook first. */
  text: z.string().min(1).max(10_000),
  voice: VoiceConfig,
  comment: z.string().nullable(),
});
export type VoiceInput = z.infer<typeof VoiceInput>;

/** The narration of a script: its sections in order (the hook section holds the chosen hook). */
export function narration(script: ScriptOutput): string {
  return script.sections.map((s) => s.text.trim()).join(" ");
}

/** PRD FR-VO-2, FR-VO-5: the polished take, its measurements, and word-level timestamps for captions. */
export const VoiceOutput = z
  .strictObject({
    audioAssetId: Id,
    durationMs: z.number().int().positive(),
    /** EBU R128 integrated loudness of the polished take. */
    integratedLufs: z.number(),
    /** The longest silence left between words. */
    longestGapMs: z.number().int().min(0),
    words: z.array(CaptionWord).min(1),
  })
  .superRefine((v, ctx) => {
    const { integratedLufs, lufsTolerance, maxGapMs } = VOICE_TARGETS;
    if (Math.abs(v.integratedLufs - integratedLufs) > lufsTolerance)
      ctx.addIssue({
        code: "custom",
        path: ["integratedLufs"],
        message: `the take is at ${v.integratedLufs} LUFS; the target is ${integratedLufs} ±${lufsTolerance}`,
      });
    if (v.longestGapMs > maxGapMs)
      ctx.addIssue({
        code: "custom",
        path: ["longestGapMs"],
        message: `a gap of ${v.longestGapMs} ms is left; gaps must be ≤ ${maxGapMs} ms`,
      });
    let previousEnd = 0;
    v.words.forEach((w, i) => {
      if (
        w.endMs < w.startMs ||
        w.startMs < previousEnd ||
        w.endMs > v.durationMs
      )
        ctx.addIssue({
          code: "custom",
          path: ["words", i],
          message: `the word "${w.text}" (${w.startMs}–${w.endMs} ms) is out of order or outside the take`,
        });
      previousEnd = Math.max(previousEnd, w.endMs);
    });
  });
export type VoiceOutput = z.infer<typeof VoiceOutput>;
