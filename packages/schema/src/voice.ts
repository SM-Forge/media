import { z } from "zod";
import { MouthCue } from "./avatar.js";
import { VoiceConfig } from "./channel.js";
import { Id, Language } from "./common.js";
import type { ScriptOutput } from "./steps.js";
import { CaptionWord } from "./storyboard.js";
import { SpokenLine } from "./voice-lines.js";
import { settingsIssues } from "./voice-settings.js";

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

/** The speaking rate a take must land in, in words per minute (V1-29a). */
export const Pace = z
  .strictObject({
    minWpm: z.number().int().min(100).max(300),
    maxWpm: z.number().int().min(100).max(300),
  })
  .refine((p) => p.minWpm < p.maxWpm, "minWpm must be below maxWpm");
export type Pace = z.infer<typeof Pace>;

/**
 * Without a pace rule in STYLE.md: the range of short-form narration. The
 * owner's references measured 170–227 words per minute (V1-24); the first
 * mock takes, at 145–178, were found "too boring" (#42).
 */
export const DEFAULT_PACE: Pace = { minWpm: 180, maxWpm: 220 };

/**
 * The pace rule of a STYLE.md ("Speak at 195–230 words per minute"), or
 * `undefined` when it has none.
 */
export function paceFromStyle(styleMd: string): Pace | undefined {
  const m =
    /(\d{3})\s*(?:–|—|-|to)\s*(\d{3})\s*(?:words per minute|words a minute|wpm|mots par minute)/i.exec(
      styleMd,
    );
  if (!m) return undefined;
  const pace = Pace.safeParse({ minWpm: Number(m[1]), maxWpm: Number(m[2]) });
  return pace.success ? pace.data : undefined;
}

/** TRD §7: the voice job reads the approved script with the channel's voice. */
export const VoiceInput = z
  .strictObject({
    language: Language,
    /** The narration: the script's sections in order, the chosen hook first. */
    text: z.string().min(1).max(10_000),
    voice: VoiceConfig,
    comment: z.string().nullable(),
    /** The channel has an avatar: lip-sync the take too (FR-AV-1, V11-02b). */
    lipSync: z.boolean().optional(),
    /** The speaking rate to fit the take to (V1-29a); none: Kokoro's own. */
    pace: Pace.optional(),
    /** Word indexes (in `text`) where a script section starts: a beat goes before each (V1-29a). */
    beats: z.array(z.number().int().positive()).optional(),
    /** `text` in lines with their moods, for a directed voice (FR-VO-10); other voices ignore them. */
    lines: z.array(SpokenLine).min(1).optional(),
  })
  .superRefine((input, ctx) => {
    const flat = (text: string) => text.split(/\s+/).filter(Boolean).join(" ");
    if (
      input.lines &&
      flat(input.lines.map((l) => l.text).join(" ")) !== flat(input.text)
    )
      ctx.addIssue({
        code: "custom",
        path: ["lines"],
        message: "the lines are not the text",
      });
    for (const { path, message } of settingsIssues(input.voice, input.language))
      ctx.addIssue({ code: "custom", path: ["voice", ...path], message });
  });
export type VoiceInput = z.infer<typeof VoiceInput>;

/** The narration of a script: its sections in order (the hook section holds the chosen hook). */
export function narration(script: ScriptOutput): string {
  return script.sections.map((s) => s.text.trim()).join(" ");
}

/** The word indexes in {@link narration} where the second and later sections start. */
export function narrationBeats(script: ScriptOutput): number[] {
  const beats: number[] = [];
  let words = 0;
  for (const section of script.sections) {
    if (words > 0) beats.push(words);
    words += section.text.split(/\s+/).filter(Boolean).length;
  }
  return [...new Set(beats)];
}

/** The longest pause the script asked a directed voice for (FR-VO-10): the one exception to `maxGapMs`. */
export const AskedGapMs = z.number().int().min(0).max(1500);

/** How a polished take misses {@link VOICE_TARGETS}. */
export function takeIssues(take: {
  integratedLufs: number;
  longestGapMs: number;
  askedGapMs?: number | undefined;
}): { path: string[]; message: string }[] {
  const { integratedLufs, lufsTolerance, maxGapMs } = VOICE_TARGETS;
  const issues = [];
  if (Math.abs(take.integratedLufs - integratedLufs) > lufsTolerance)
    issues.push({
      path: ["integratedLufs"],
      message: `the take is at ${take.integratedLufs} LUFS; the target is ${integratedLufs} ±${lufsTolerance}`,
    });
  const most = Math.max(maxGapMs, take.askedGapMs ?? 0);
  if (take.longestGapMs > most)
    issues.push({
      path: ["longestGapMs"],
      message: `a gap of ${take.longestGapMs} ms is left; gaps must be ≤ ${most} ms`,
    });
  return issues;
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
    askedGapMs: AskedGapMs.optional(),
    words: z.array(CaptionWord).min(1),
    /** The take's speaking rate: its words over its length (V1-29a). */
    wordsPerMinute: z.number().int().positive().optional(),
    /** Rhubarb's mouth shapes over the take, when the input asked for lip sync (V11-02b). */
    mouthCues: z.array(MouthCue).optional(),
  })
  .superRefine((v, ctx) => {
    for (const issue of takeIssues(v))
      ctx.addIssue({ code: "custom", ...issue });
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
    let cueEnd = 0;
    v.mouthCues?.forEach((c, i) => {
      if (c.startMs < cueEnd || c.endMs > v.durationMs)
        ctx.addIssue({
          code: "custom",
          path: ["mouthCues", i],
          message: `the mouth cue ${c.startMs}–${c.endMs} ms overlaps the one before or is outside the take`,
        });
      cueEnd = Math.max(cueEnd, c.endMs);
    });
  });
export type VoiceOutput = z.infer<typeof VoiceOutput>;
