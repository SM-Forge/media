import { z } from "zod";
import { Id } from "./common.js";
import type { CaptionWord } from "./storyboard.js";

// V12-31 (FR-SD-1…3): the sound effects of a video. The preview job places
// them on the finished timing; the preview and the final film play the same
// ones, at the same moments, at the same levels (ADR-M10, ADR-M15).

/** A sound of the worker's library: where it comes from, then an id of that source. */
export const SoundId = z
  .string()
  .max(60)
  .regex(/^[a-z][a-z0-9]*-[a-z0-9-]+$/, "expected source-id");

/**
 * How loud a sound is, by what it does. Its file is at the reference level of
 * the worker's `sounds.py`: its loudest 0.4 s at −12 LUFS, or less when its
 * peaks reach the ceiling first. These only turn it down. Measured on the
 * pilot the owner approved (2026-12-24): under the voice, its one big hit was
 * 3 dB below it, its strong ones 6, its ordinary ones 11, its small ones 17.
 */
export const SOUND_LEVELS = {
  big: 0,
  strong: -4,
  normal: -8,
  quiet: -14,
} as const;
export const MIN_SOUND_GAIN_DB = -40;
export type SoundLevel = keyof typeof SOUND_LEVELS;
export const SoundLevel = z.enum(["big", "strong", "normal", "quiet"]);
/** The small sounds of what moves on screen: a scene that comes in, something that lands. */
export const MOVEMENT_DB = { enters: -11, lands: -16 } as const;

/** A recording, and where it comes from (FR-LIB-3). */
export const SoundAbout = z.strictObject({
  sound: SoundId,
  title: z.string().min(1).max(200),
  /** Who made it, or the set it is in. */
  collection: z.string().max(200),
  source: z.string().min(1).max(120),
  /** A key of `LICENCES`. */
  licence: z.string().min(1).max(60),
  credit: z.string().min(1).max(300).nullable(),
  page: z.url({ protocol: /^https$/ }).nullable(),
});
export type SoundAbout = z.infer<typeof SoundAbout>;

/** A sound cut for one moment. */
export const SoundChoice = SoundAbout.extend({
  assetId: Id,
  durationMs: z.number().int().positive(),
  /** How far into the file its attack is: that is what falls on the moment. */
  leadMs: z.number().int().min(0),
});
export type SoundChoice = z.infer<typeof SoundChoice>;

/**
 * A crowd, rain, an engine: heard for as long as its picture, low while the
 * voice speaks, and at its own level when it stops (V12-39). Absent: a hit.
 */
const GoesOn = z.boolean().optional();

export const PlacedSound = z
  .strictObject({
    id: z.string().min(1).max(40),
    /** `moment`: the agent asked for it; `movement`: a fixed rule did. */
    by: z.enum(["moment", "movement"]),
    atMs: z.number().int().min(0),
    /** What is heard, in words. */
    hear: z.string().min(1).max(300),
    why: z.string().max(400),
    gainDb: z.number().min(MIN_SOUND_GAIN_DB).max(0),
    goesOn: GoesOn,
    /** The best first. */
    choices: z.array(SoundChoice).min(1).max(4),
    /** The one that plays; null: silence. */
    chosen: z.number().int().min(0).nullable(),
  })
  .refine((s) => s.chosen === null || s.chosen < s.choices.length, {
    message: "chosen must point to one of the choices",
    path: ["chosen"],
  });
export type PlacedSound = z.infer<typeof PlacedSound>;

/** The reserved id of the optional sound that carries the closing breath (V12-56). */
export const CLOSING_SOUND = "closing-breath";
/** And of the ones under the pauses before a reveal (V12-70): two at most. */
export const HOLD_SOUNDS = ["hold-breath-1", "hold-breath-2"] as const;
/** Whether a placed sound carries a breath: not one of the video's moments. */
export const isBreath = (id: string): boolean =>
  id === CLOSING_SOUND || (HOLD_SOUNDS as readonly string[]).includes(id);

/** What the library remembers of a recording (FR-SD-4): one item per sound, whose key is its id. */
export const SoundMemory = z.object({
  title: z.string(),
  collection: z.string(),
  credit: z.string().nullable(),
  page: z.string().nullable(),
  /** What it was heard as in the videos the owner approved, the last ones first. */
  heardAs: z.array(z.string()),
  /** The owner never wants to hear it again. */
  banned: z.boolean(),
});
export type SoundMemory = z.infer<typeof SoundMemory>;

/** `PUT /api/library/sounds/ban`: bans a recording, or takes that back. */
export const SoundBan = z.strictObject({
  about: SoundAbout,
  banned: z.boolean(),
});
export type SoundBan = z.infer<typeof SoundBan>;

/** Why a preview has no effects, when it should have had some. */
export const NO_SOUNDS = {
  not_installed: "The worker has no sound library yet.",
  failed: "The sounds could not be made. The video itself is complete.",
} as const;
export const NoSounds = z.enum(["not_installed", "failed"]);
export type NoSounds = z.infer<typeof NoSounds>;

/** A sound as it plays: the final render needs nothing more. */
export const HeardSound = z.strictObject({
  assetId: Id,
  /** When the file starts; before 0, its start is cut. */
  startMs: z.number().int(),
  durationMs: z.number().int().positive(),
  gainDb: z.number().min(MIN_SOUND_GAIN_DB).max(0),
  goesOn: GoesOn,
});
export type HeardSound = z.infer<typeof HeardSound>;

/** One choice as it would play, even if it is not selected. */
export function heardChoice(
  { atMs, gainDb, goesOn }: PlacedSound,
  choice: SoundChoice,
): HeardSound {
  return {
    assetId: choice.assetId,
    startMs: atMs - choice.leadMs,
    durationMs: choice.durationMs,
    gainDb,
    ...(goesOn ? { goesOn } : {}),
  };
}

/** The sounds that play, in order. */
export const heardSounds = (
  sounds: readonly PlacedSound[] | undefined,
): HeardSound[] =>
  (sounds ?? [])
    .flatMap((sound) => {
      const choice =
        sound.chosen === null ? undefined : sound.choices[sound.chosen];
      return choice ? [heardChoice(sound, choice)] : [];
    })
    .sort((a, b) => a.startMs - b.startMs);

/** The lines that name who made the sounds that play, for the licences that ask for it (CC BY). */
export const soundCredits = (
  sounds: readonly PlacedSound[] | undefined,
): string[] => [
  ...new Set(
    (sounds ?? []).flatMap(({ choices, chosen }) => {
      const s = chosen === null ? undefined : choices[chosen];
      return s?.credit && s.licence.startsWith("CC-BY-")
        ? [
            `Sound: “${s.title}”, ${s.credit}, ${s.licence.replace(/^CC-BY-/, "CC BY ")}`,
          ]
        : [];
    }),
  ),
];

/** How much of the effects stays under the voice, as in the approved pilot: −4.7 dB. */
const UNDER_VOICE = 0.58;
/** A pause this short is still the voice speaking. */
const BREATH_MS = 250;
/** How long the effects take to step back, and to return. */
const RAMP_MS = 90;
/** A sound that goes on moves slowly, and stays low between two sentences: else it pumps. */
const GOES_ON = { breathMs: 700, rampMs: 350 } as const;

type Spoken = readonly Pick<CaptionWord, "startMs" | "endMs">[];

/** When the voice speaks, its short pauses included. */
export function spokenSpans(
  words: Spoken,
  breathMs = BREATH_MS,
): { startMs: number; endMs: number }[] {
  const spans: { startMs: number; endMs: number }[] = [];
  for (const { startMs, endMs } of words) {
    const last = spans.at(-1);
    if (last && startMs - last.endMs <= breathMs)
      last.endMs = Math.max(last.endMs, endMs);
    else spans.push({ startMs, endMs });
  }
  return spans;
}

/** What the effects are multiplied by at `ms`, so that the voice stays clear: 1 in a silence. */
export function underVoice(
  spans: ReturnType<typeof spokenSpans>,
  ms: number,
  rampMs = RAMP_MS,
): number {
  const near = Math.min(
    ...spans.map((s) => Math.max(s.startMs - ms, ms - s.endMs, 0)),
  );
  const spoken = Math.max(0, 1 - near / rampMs);
  return 1 - (1 - UNDER_VOICE) * spoken;
}

/** A level in dB as a factor. */
export const fromDb = (db: number): number => 10 ** (db / 20);

/**
 * How loud a sound is at `ms` of the film, as a factor: the preview and the
 * final film both ask here. Under the voice, one that goes on is never above
 * an ordinary sound: it would cover the words for as long as it lasts.
 */
export function levelOver(
  words: Spoken,
): (sound: Pick<HeardSound, "gainDb" | "goesOn">, ms: number) => number {
  const spans = spokenSpans(words);
  const slow = spokenSpans(words, GOES_ON.breathMs);
  return ({ gainDb, goesOn }, ms) => {
    const own = fromDb(gainDb);
    if (!goesOn) return own * underVoice(spans, ms);
    const low = Math.min(own, fromDb(SOUND_LEVELS.normal)) * UNDER_VOICE;
    const spoken =
      (1 - underVoice(slow, ms, GOES_ON.rampMs)) / (1 - UNDER_VOICE);
    return own + (low - own) * spoken;
  };
}
