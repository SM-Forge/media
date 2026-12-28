import {
  FINAL_SPEC,
  MIN_SOUND_GAIN_DB,
  levelOver,
  spokenSpans,
  type CaptionWord,
  type FilmFinding,
  type HeardSound,
} from "@media/schema";
import type { Tracks } from "../audio/mix.js";

// V12-46: the voice stays clear, and even. The loudness of the whole is
// TRD §8's, and a film that misses it is refused.

const { sampleRate: RATE, channels: CHANNELS } = FINAL_SPEC;
/** An effect is measured in steps this long. */
const STEP_MS = 100;
/** The voice around the effect says how loud it is. */
const AROUND_MS = 2_000;
/** In the films the owner accepted an effect is 6.6 dB under the voice at least; the one big hit of the pilot, 3. */
const CLEAR_DB = 3;
/** Longer than a hit: long enough to cover a word. */
const COVERS_MS = 200;
const COVERS_STEPS = Math.ceil(COVERS_MS / STEP_MS);
const MARGIN_DB = 1;
/** The phrases of the accepted films are within 3 dB of each other. */
const UNEVEN_DB = 6;
const PHRASE_WORDS = 3;
const PHRASE_END = /[.,?!:;…]["»”’)]*$/;

const db = (power: number) => 10 * Math.log10(power + 1e-12);

/** The mean power of a track between two moments. */
function power(track: Float32Array, fromMs: number, toMs: number): number {
  const at = (ms: number) =>
    Math.max(
      0,
      Math.min(track.length, Math.round((ms * RATE) / 1000) * CHANNELS),
    );
  const [from, to] = [at(fromMs), at(toMs)];
  let sum = 0;
  for (let i = from; i < to; i += 1) sum += track[i]! ** 2;
  return to > from ? sum / (to - from) : 0;
}

/** The same speech windows and levels drive preview placement and the film's finding. */
export function soundCoverage(words: readonly CaptionWord[]) {
  const spans = spokenSpans(words);
  const levelOf = levelOver(words);
  const speakingLevel = (voice: Float32Array, ms: number) => {
    let energy = 0;
    let duration = 0;
    for (const span of spans) {
      const start = Math.max(span.startMs, ms - AROUND_MS);
      const end = Math.min(span.endMs, ms + AROUND_MS);
      if (end <= start) continue;
      energy += power(voice, start, end) * (end - start);
      duration += end - start;
    }
    return db(energy / duration);
  };

  return (sound: HeardSound) => {
    const windows: number[] = [];
    for (
      let ms = Math.max(0, sound.startMs);
      ms < sound.startMs + sound.durationMs;
      ms += STEP_MS
    ) {
      if (spans.some((s) => s.startMs <= ms && s.endMs >= ms + STEP_MS))
        windows.push(ms);
    }
    if (windows.length < COVERS_STEPS) return undefined;

    return (voice: Float32Array, samples: Float32Array) => {
      const over = windows.flatMap((ms) => {
        const offset = ms - sound.startMs;
        const center = ms + STEP_MS / 2;
        const effect = db(power(samples, offset, offset + STEP_MS));
        const ceiling = speakingLevel(voice, ms) - CLEAR_DB;
        const atGain = (gainDb: number) =>
          effect + 20 * Math.log10(levelOf({ ...sound, gainDb }, center));
        if (atGain(sound.gainDb) <= ceiling) return [];
        // At the minimum gain the speech cap of a continuing sound is inactive.
        // Below that cap, every dB of gain gives exactly one dB of output.
        return [
          {
            ms,
            gainDb: MIN_SOUND_GAIN_DB + ceiling - atGain(MIN_SOUND_GAIN_DB),
          },
        ];
      });
      if (over.length < COVERS_STEPS) return undefined;

      // The check tolerates one loud step. Lower from the threshold of the
      // second-loudest step, so an isolated peak does not turn the whole sound down.
      const atMs = Math.round(over[0]!.ms);
      over.sort((a, b) => a.gainDb - b.gainDb);
      return {
        atMs,
        gainDb: Math.max(
          MIN_SOUND_GAIN_DB,
          over[COVERS_STEPS - 1]!.gainDb - MARGIN_DB,
        ),
      };
    };
  };
}

function covering(
  { voice, effects }: Tracks,
  words: readonly CaptionWord[],
): FilmFinding[] {
  const coverage = soundCoverage(words);
  return effects.flatMap(({ sound, samples }) => {
    const found = coverage(sound)?.(voice, samples);
    return found
      ? [
          {
            check: "sound",
            atMs: found.atMs,
            what: "A sound effect is as loud as the voice, and may cover it.",
            redo: "preview",
          },
        ]
      : [];
  });
}

/** The phrases that are much louder or quieter than the others. */
function uneven(
  voice: Float32Array,
  words: readonly CaptionWord[],
): FilmFinding[] {
  const phrases: CaptionWord[][] = [[]];
  for (const word of words) {
    phrases.at(-1)!.push(word);
    if (PHRASE_END.test(word.text)) phrases.push([]);
  }
  const loud = phrases
    .filter((p) => p.length >= PHRASE_WORDS)
    .map((p) => ({
      atMs: p[0]!.startMs,
      text: p.map((w) => w.text).join(" "),
      db: db(power(voice, p[0]!.startMs, p.at(-1)!.endMs)),
    }));
  const usual = loud.map((p) => p.db).sort((a, b) => a - b)[
    Math.floor(loud.length / 2)
  ]!;
  return loud
    .filter((p) => Math.abs(p.db - usual) > UNEVEN_DB)
    .map((p) => ({
      check: "sound",
      atMs: p.atMs,
      what: `The voice is much ${p.db > usual ? "louder" : "quieter"} than usual: “${p.text.slice(0, 80)}”`,
    }));
}

export function soundFindings(
  tracks: Tracks,
  words: readonly CaptionWord[],
): FilmFinding[] {
  return [...covering(tracks, words), ...uneven(tracks.voice, words)];
}
