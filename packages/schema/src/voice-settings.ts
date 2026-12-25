import { z } from "zod";
import type { VoiceConfig } from "./channel.js";
import { Id, type Language } from "./common.js";
import type { Pace } from "./voice.js";

// PRD FR-VO-7: what the Voice Lab tunes, in ranges that keep a voice usable.
// Every setting is optional: without one, a voice sounds as it always did.

/** One word and how to say it, spelled as it sounds: `kubectl`, "cube control". */
export const WordSpelling = z.strictObject({
  word: z.string().trim().min(1).max(40),
  say: z.string().trim().min(1).max(80),
});
export type WordSpelling = z.infer<typeof WordSpelling>;

export const VOICE_RANGES = {
  /** Kokoro stays natural between these speeds; past them the voice warps. */
  speed: { min: 0.8, max: 1.5 },
  /** With what the detection adds, the longest pause stays under FR-VO-2's 400 ms. */
  pauseMs: { min: 100, max: 350 },
  warmth: { min: -4, max: 4 },
  clarity: { min: -4, max: 4 },
  /** In dB; never 0: noise reduction is a fixed part of the polish (FR-VO-2). */
  noiseReduction: { min: 3, max: 24 },
  expressiveness: { min: 0, max: 100 },
  stability: { min: 0, max: 100 },
  seed: { min: 0, max: 9_999 },
} as const;
const int = ({ min, max }: { min: number; max: number }) =>
  z.number().int().min(min).max(max);

export const VoiceSettings = z
  .strictObject({
    /** How fast it speaks (1: the voice's own); without it, the channel's pace decides (V1-29a). */
    speed: z.number().min(VOICE_RANGES.speed.min).max(VOICE_RANGES.speed.max),
    /** The longest pause left between sentences. */
    pauseMs: int(VOICE_RANGES.pauseMs),
    warmth: int(VOICE_RANGES.warmth),
    clarity: int(VOICE_RANGES.clarity),
    noiseReduction: int(VOICE_RANGES.noiseReduction),
    words: z
      .array(WordSpelling)
      .max(100)
      .refine(
        (words) =>
          new Set(words.map((w) => w.word.toLowerCase())).size === words.length,
        "a word is listed twice",
      ),
    /** The sample the clone imitates; without it, the best stretch of all of them. */
    reference: Id,
    /** The native voice under the owner's timbre (FR-VO-4). */
    baseVoice: z.string().min(1),
    expressiveness: int(VOICE_RANGES.expressiveness),
    /** High: every take alike; low: more varied, less safe. */
    stability: int(VOICE_RANGES.stability),
    /** Another number, another take with the same settings. */
    seed: int(VOICE_RANGES.seed),
  })
  .partial();
export type VoiceSettings = z.infer<typeof VoiceSettings>;

/** What a voice does without a setting; `speed` and `reference` have none. */
export const DEFAULT_VOICE_SETTINGS = {
  pauseMs: 200,
  warmth: 0,
  clarity: 0,
  noiseReduction: 12,
  words: [],
  /** T1/T2, the owner's pick EN-1. */
  baseVoice: "am_michael",
  expressiveness: 50,
  stability: 50,
  seed: 0,
} as const satisfies VoiceSettings;

/**
 * The free engines of the library voices (ADR-M7). `qwen3` is directed: it
 * takes a mood for each line (FR-VO-10), and needs a Mac's GPU.
 */
export const LIBRARY_ENGINES = ["kokoro", "qwen3"] as const;
export type LibraryEngine = (typeof LIBRARY_ENGINES)[number];

/** A free voice of a library engine. */
export interface LibraryVoice {
  id: string;
  engine: LibraryEngine;
  language: Language;
  name: string;
  gender: "woman" | "man";
  accent: "American" | "British" | "French";
}

const KOKORO_GROUPS = [
  ["af", "en", "woman", "American"],
  ["am", "en", "man", "American"],
  ["bf", "en", "woman", "British"],
  ["bm", "en", "man", "British"],
  ["ff", "fr", "woman", "French"],
] as const;
const KOKORO_NAMES: Record<(typeof KOKORO_GROUPS)[number][0], string> = {
  af: "heart alloy aoede bella jessica kore nicole nova river sarah sky",
  am: "michael adam echo eric fenrir liam onyx puck santa",
  bf: "emma alice isabella lily",
  bm: "george daniel fable lewis",
  ff: "siwis",
};

/** The owner's pick for the quality pass (V12-21, #134). */
const AIDEN: LibraryVoice = {
  id: "aiden",
  engine: "qwen3",
  language: "en",
  name: "Aiden",
  gender: "man",
  accent: "American",
};

/** Every library voice in a language a channel can have; the first of each group is the best known here. */
export const LIBRARY_VOICES: readonly LibraryVoice[] = [
  ...KOKORO_GROUPS.flatMap(([prefix, language, gender, accent]) =>
    KOKORO_NAMES[prefix].split(" ").map((name) => ({
      id: `${prefix}_${name}`,
      engine: "kokoro" as const,
      language,
      name: name.charAt(0).toUpperCase() + name.slice(1),
      gender,
      accent,
    })),
  ),
  AIDEN,
];
export const libraryVoice = (id: string): LibraryVoice | undefined =>
  LIBRARY_VOICES.find((v) => v.id === id);

/** A library voice as it is, as a channel or a test take names it. */
export const asLibraryConfig = (
  id: string,
): Extract<VoiceConfig, { source: "library" }> => ({
  source: "library",
  engine: libraryVoice(id)?.engine ?? "kokoro",
  voice: id,
});

/**
 * How a voice speaks: a library voice; one that is directed line by line
 * (FR-VO-10); the owner's timbre over a native English voice; or the owner's
 * clone directly, always so in French (FR-VO-3, FR-VO-4).
 */
export type Speaking = "library" | "directed" | "native" | "clone";
export function speakingOf(voice: VoiceConfig, language: Language): Speaking {
  if (voice.source === "library")
    return voice.engine === "qwen3" ? "directed" : "library";
  return language === "en" ? (voice.delivery ?? "native") : "clone";
}

type Setting = keyof VoiceSettings;
const POLISH = [
  "speed",
  "pauseMs",
  "warmth",
  "clarity",
  "noiseReduction",
  "words",
] as const satisfies Setting[];
/** FR-VO-7: only the settings the engine really applies. */
export const SETTINGS_OF: Record<Speaking, readonly Setting[]> = {
  library: POLISH,
  // Its script sets the pauses, and a generated voice has no noise to remove.
  directed: ["speed", "warmth", "clarity", "words", "seed"],
  native: [...POLISH, "reference", "baseVoice"],
  clone: [...POLISH, "reference", "expressiveness", "stability", "seed"],
};

/**
 * The voice without what says nothing: settings it does not have, and
 * settings at their default. Two voices that sound alike look alike.
 */
export function tidyVoice(voice: VoiceConfig, language: Language): VoiceConfig {
  const given = voice.settings ?? {};
  const settings: VoiceSettings = Object.fromEntries(
    SETTINGS_OF[speakingOf(voice, language)].flatMap((key) => {
      const value = given[key];
      const same =
        value === undefined ||
        JSON.stringify(value) ===
          JSON.stringify((DEFAULT_VOICE_SETTINGS as VoiceSettings)[key]);
      return same ? [] : [[key, value]];
    }),
  );
  const own = Object.keys(settings).length > 0 ? { settings } : {};
  if (voice.source === "library") {
    const { source, engine, voice: id } = voice;
    return { source, engine, voice: id, ...own };
  }
  const { source, engine, sampleAssetIds, delivery } = voice;
  return {
    source,
    engine,
    sampleAssetIds,
    ...(language === "en" && delivery === "clone" ? { delivery } : {}),
    ...own,
  };
}

/** Whether two voices sound the same; the order of the samples does not count. */
export function sameVoice(
  a: VoiceConfig,
  b: VoiceConfig,
  language: Language,
): boolean {
  const [x, y] = [a, b].map((voice) => {
    const tidy = tidyVoice(voice, language);
    return JSON.stringify(
      tidy.source === "clone"
        ? {
            ...tidy,
            sampleAssetIds: [...tidy.sampleAssetIds].sort((x, y) =>
              x.localeCompare(y),
            ),
          }
        : tidy,
    );
  });
  return x === y;
}

/** Whether a voice can say the same text in another way: its settings have a `seed`. */
export const canVary = (voice: VoiceConfig, language: Language): boolean =>
  SETTINGS_OF[speakingOf(voice, language)].includes("seed");

const unseeded = (voice: VoiceConfig): VoiceConfig => ({
  ...voice,
  settings: { ...voice.settings, seed: undefined },
});

/** The same voice, whichever of its variations speaks. */
export const sameSpeaker = (
  a: VoiceConfig,
  b: VoiceConfig,
  language: Language,
): boolean => sameVoice(unseeded(a), unseeded(b), language);

/**
 * `voice` when its step runs again after `before` spoke (FR-VO-11). If that
 * was the same voice, it keeps its variation, or gets the next one when the
 * owner wants `another` take: with the same one it would come out the same.
 */
export function voiceAgain(
  before: VoiceConfig,
  voice: VoiceConfig,
  { language, another }: { language: Language; another: boolean },
): VoiceConfig {
  if (!canVary(voice, language) || !sameSpeaker(before, voice, language))
    return voice;
  const [was, set] = [before, voice].map(
    (v) => v.settings?.seed ?? DEFAULT_VOICE_SETTINGS.seed,
  ) as [number, number];
  // A variation the owner set since then has not been heard yet.
  const next = Math.max(set, another ? was + 1 : was);
  const seed = next > VOICE_RANGES.seed.max ? VOICE_RANGES.seed.min : next;
  return seed === set
    ? voice
    : { ...voice, settings: { ...voice.settings, seed } };
}

export interface VoiceIssue {
  path: (string | number)[];
  message: string;
}

/** The settings this voice cannot have. */
export function settingsIssues(
  voice: VoiceConfig,
  language: Language,
): VoiceIssue[] {
  const settings = voice.settings ?? {};
  const speaking = speakingOf(voice, language);
  const issues: VoiceIssue[] = [];
  for (const key of Object.keys(settings) as Setting[])
    if (settings[key] !== undefined && !SETTINGS_OF[speaking].includes(key))
      issues.push({
        path: ["settings", key],
        message: `${SPEAKING_NAMES[speaking]} has no ${key} setting`,
      });
  if (issues.length > 0) return issues;
  const { reference, baseVoice } = settings;
  if (
    voice.source === "clone" &&
    reference &&
    !voice.sampleAssetIds.includes(reference)
  )
    issues.push({
      path: ["settings", "reference"],
      message: "the reference is not one of the voice's samples",
    });
  const base = baseVoice ? libraryVoice(baseVoice) : undefined;
  if (baseVoice && (base?.language !== "en" || base.engine !== "kokoro"))
    issues.push({
      path: ["settings", "baseVoice"],
      message: `${baseVoice} is not an English Kokoro voice`,
    });
  return issues;
}
const SPEAKING_NAMES: Record<Speaking, string> = {
  library: "a library voice",
  directed: "a directed voice",
  native: "the native delivery",
  clone: "a direct clone",
};

/** Everything that stops this voice from speaking `language` (FR-VO-1, ADR-M7). */
export function voiceIssues(
  voice: VoiceConfig,
  language: Language,
): VoiceIssue[] {
  const engine =
    voice.source === "library"
      ? asLibraryConfig(voice.voice).engine
      : "chatterbox";
  if (voice.engine !== engine)
    return [
      {
        path: ["engine"],
        message:
          voice.source === "library"
            ? `${voice.engine} does not have this voice; ${voice.voice} uses ${engine}`
            : `${voice.engine} is not available; cloned voices use ${engine}`,
      },
    ];
  if (voice.source === "library") {
    const known = libraryVoice(voice.voice);
    if (known?.language !== language)
      return [
        {
          path: ["voice"],
          message: known
            ? `${voice.voice} speaks ${known.language}, not ${language}`
            : `${voice.voice} is not a library voice`,
        },
      ];
  }
  return settingsIssues(voice, language);
}

/** Raise it when an engine or its lexicon changes what it says: kept speech is then made again. */
const SPEECH_REVISION = 1;

/**
 * What the generated speech depends on, before the polish. Two takes with
 * the same key share it, so changing only the tone costs no new speech
 * (FR-VO-7). Without a speed, Kokoro is fitted to the pace of the polished
 * take, which the pauses change; a direct clone and a directed voice get
 * their speed afterwards.
 */
export function speechKey({
  language,
  text,
  voice,
  pace,
}: {
  language: Language;
  text: string;
  voice: VoiceConfig;
  pace: Pace;
}): string {
  const s = { ...DEFAULT_VOICE_SETTINGS, ...voice.settings };
  const speaking = speakingOf(voice, language);
  const rate = s.speed ?? [pace.minWpm, pace.maxWpm, s.pauseMs];
  const words = s.words
    .map((w) => [w.word, w.say] as const)
    .sort(([a], [b]) => a.localeCompare(b));
  const samples =
    voice.source === "clone"
      ? s.reference
        ? [s.reference]
        : voice.sampleAssetIds
      : [];
  const speaker = {
    library: () => [voice.source === "library" && voice.voice, rate],
    directed: () => [voice.source === "library" && voice.voice, s.seed],
    native: () => [samples, s.baseVoice, rate],
    clone: () => [samples, s.expressiveness, s.stability, s.seed],
  }[speaking]();
  return JSON.stringify([
    SPEECH_REVISION,
    language,
    text,
    voice.engine,
    speaking,
    speaker,
    words,
  ]);
}
