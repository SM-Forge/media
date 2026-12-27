import {
  CLOSING_SOUND,
  HOLD_SOUNDS,
  sectionStarts,
  sentences,
  spokenWords,
  type PreviewInput,
} from "@media/schema";

// The cut file peaks in the breath. At the reference level and with the
// existing goesOn ducking, the peak sits about 20 dB below the voice.
export const CLOSING_GAIN_DB = -17;

type Said = Pick<PreviewInput, "script" | "voice">;

/** A gap longer than this is a take's long pause from before the breaths. */
const LONGEST_GAP_MS = 700;

/** A breath between the last word `before` it and the next one, at `ending`. */
function windowOf(
  id: string,
  before: number | undefined,
  ending: number,
  durationMs: number,
) {
  // A legacy take may still have the long pause. Keep its existing treatment.
  if (
    before === undefined ||
    ending <= before ||
    ending - before > LONGEST_GAP_MS
  )
    return undefined;
  const start = Math.max(0, before - 1000);
  const end = Math.min(durationMs, ending + 1400);
  const peak = Math.round((before + ending) / 2);
  if (peak <= start || peak >= end) return undefined;
  return { id, start, before, ending, peak, end };
}
export type BreathWindow = NonNullable<ReturnType<typeof windowOf>>;

export function closingWindow({ script, voice }: Said) {
  const section = script.sections.findIndex((s) => s.kind === "cta");
  if (section < 1) return undefined;
  const ending = sectionStarts(script, voice.words)[section]!;
  const before = voice.words.findLast((w) => w.startMs < ending)?.endMs;
  return windowOf(CLOSING_SOUND, before, ending, voice.durationMs);
}

/** The breaths of the script's `hold` pauses (V12-70), clear of one another and of the ending's. */
function holdWindows({ script, voice }: Said): BreathWindow[] {
  const { words } = voice;
  const total = script.sections.reduce(
    (n, s) => n + spokenWords(s.text).length,
    0,
  );
  const closing = closingWindow({ script, voice });
  const found: BreathWindow[] = [];
  let said = 0;
  for (const section of script.sections) {
    const all = sentences(section.text);
    // As the voice does: pauses that are not one per sentence are not followed.
    const pauses =
      section.kind !== "cta" && section.pauses?.length === all.length
        ? section.pauses
        : [];
    for (const [i, sentence] of all.entries()) {
      said += spokenWords(sentence).length;
      const id = HOLD_SOUNDS[found.length];
      if (pauses[i] !== "hold" || !id) continue;
      // Captions and script should have the same words; if not, scale.
      const next = Math.round((said * words.length) / total);
      const word = words[next];
      if (!word) continue;
      const window = windowOf(
        id,
        words[next - 1]?.endMs,
        word.startMs,
        voice.durationMs,
      );
      if (
        window &&
        (found.at(-1)?.end ?? 0) <= window.start &&
        (!closing || window.end <= closing.start)
      )
        found.push(window);
    }
  }
  return found;
}

/** Every breath of the video, in order. */
export function breathWindows(input: Said): BreathWindow[] {
  const closing = closingWindow(input);
  return [...holdWindows(input), ...(closing ? [closing] : [])];
}
