import { sectionStarts, type PreviewInput } from "@media/schema";

/** A regular placed sound with a reserved id, including in older Studios. */
export const CLOSING_SOUND = "closing-breath";
export const CLOSING_LABEL = "Sound before the closing words";
export const CLOSING_NOTE = "Without this sound, there is a short silence.";

// The cut file peaks in the breath. At the reference level and with the
// existing goesOn ducking, the peak sits about 20 dB below the voice.
export const CLOSING_GAIN_DB = -17;

export function closingWindow({ script, voice }: PreviewInput) {
  const section = script.sections.findIndex((s) => s.kind === "cta");
  if (section < 1) return undefined;
  const ending = sectionStarts(script, voice.words)[section]!;
  const before = voice.words.findLast((w) => w.startMs < ending)?.endMs;
  // A legacy take may still have the long pause. Keep its existing treatment.
  if (before === undefined || ending <= before || ending - before > 700)
    return undefined;
  const start = Math.max(0, before - 1000);
  const end = Math.min(voice.durationMs, ending + 1400);
  const peak = Math.round((before + ending) / 2);
  if (peak <= start || peak >= end) return undefined;
  return { start, before, ending, peak, end };
}
export type ClosingWindow = NonNullable<ReturnType<typeof closingWindow>>;
