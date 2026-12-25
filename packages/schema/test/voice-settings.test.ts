import { describe, expect, test } from "vitest";
import {
  asLibraryConfig,
  DEFAULT_PACE,
  DEFAULT_VOICE_SETTINGS,
  LIBRARY_VOICES,
  libraryVoice,
  SETTINGS_OF,
  settingsIssues,
  speakingOf,
  sameVoice,
  speechKey,
  tidyVoice,
  VOICE_RANGES,
  voiceAgain,
  VoiceConfig,
  voiceIssues,
  VoiceSettings,
  type VoiceSettings as Settings,
} from "../src/index.js";

// V12-07a (PRD FR-VO-7): the settings of a voice, their ranges, and which
// voice has which.
const A = "6f1c1b7e-0000-4000-8000-0000000000a1";
const B = "6f1c1b7e-0000-4000-8000-0000000000b1";
const library = (settings?: Settings): VoiceConfig => ({
  source: "library",
  engine: "kokoro",
  voice: "af_heart",
  ...(settings && { settings }),
});
const clone = (
  settings?: Settings,
  delivery?: "native" | "clone",
): VoiceConfig => ({
  source: "clone",
  engine: "chatterbox",
  sampleAssetIds: [A, B],
  ...(delivery && { delivery }),
  ...(settings && { settings }),
});
const messages = (voice: VoiceConfig, language: "en" | "fr" = "en") =>
  voiceIssues(voice, language).map((i) => i.message);

describe("ranges", () => {
  test("a voice from before the settings is still valid, and stays as it is", () => {
    for (const voice of [library(), clone(), clone(undefined, "clone")]) {
      expect(VoiceConfig.parse(voice)).toEqual(voice);
      expect(messages(voice)).toEqual([]);
    }
    expect(VoiceSettings.parse(DEFAULT_VOICE_SETTINGS)).toEqual(
      DEFAULT_VOICE_SETTINGS,
    );
  });

  test.each([
    { speed: 0.79 },
    { speed: 1.51 },
    { pauseMs: 400 },
    { warmth: 5 },
    { clarity: 0.5 },
    { noiseReduction: 0 },
    { expressiveness: 101 },
    { stability: -1 },
    { seed: 10_000 },
    { reference: "not an id" },
    { words: [{ word: " ", say: "x" }] },
    {
      words: [
        { word: "Git", say: "a" },
        { word: "git", say: "b" },
      ],
    },
    { echo: 1 },
  ])("%j is refused", (settings) => {
    expect(VoiceSettings.safeParse(settings).success).toBe(false);
  });
});

describe("which voice has which setting", () => {
  test("the owner's clone speaks directly in French, over a native voice in English", () => {
    expect(speakingOf(library(), "en")).toBe("library");
    expect(speakingOf(clone(), "en")).toBe("native");
    expect(speakingOf(clone(undefined, "clone"), "en")).toBe("clone");
    expect(speakingOf(clone(undefined, "native"), "fr")).toBe("clone");
  });

  test("a setting the engine does not apply is refused by name", () => {
    expect(messages(library({ seed: 1, warmth: 1 }))).toEqual([
      "a library voice has no seed setting",
    ]);
    expect(messages(clone({ expressiveness: 60 }))).toEqual([
      "the native delivery has no expressiveness setting",
    ]);
    expect(messages(clone({ baseVoice: "bm_george" }), "fr")).toEqual([
      "a direct clone has no baseVoice setting",
    ]);
    expect(messages(clone({ baseVoice: "bm_george", reference: B }))).toEqual(
      [],
    );
    for (const keys of Object.values(SETTINGS_OF))
      for (const key of keys) expect(VoiceSettings.shape).toHaveProperty(key);
  });

  test("the reference is one of its samples; the native voice underneath is English", () => {
    const other = "6f1c1b7e-0000-4000-8000-0000000000c1";
    expect(
      settingsIssues(clone({ reference: other, baseVoice: "ff_siwis" }), "en"),
    ).toEqual([
      {
        path: ["settings", "reference"],
        message: "the reference is not one of the voice's samples",
      },
      {
        path: ["settings", "baseVoice"],
        message: "ff_siwis is not an English Kokoro voice",
      },
    ]);
  });

  test("library voices by language, and the engine of each source", () => {
    expect(LIBRARY_VOICES).toHaveLength(30);
    expect(LIBRARY_VOICES.filter((v) => v.language === "fr")).toEqual([
      {
        id: "ff_siwis",
        engine: "kokoro",
        language: "fr",
        name: "Siwis",
        gender: "woman",
        accent: "French",
      },
    ]);
    expect(libraryVoice("nobody")).toBeUndefined();
    expect(messages(library(), "fr")).toEqual(["af_heart speaks en, not fr"]);
    expect(messages({ ...library(), voice: "x" } as VoiceConfig)).toEqual([
      "x is not a library voice",
    ]);
    expect(messages({ ...library(), engine: "chatterbox" })).toEqual([
      "chatterbox does not have this voice; af_heart uses kokoro",
    ]);
    expect(messages({ ...clone(), engine: "kokoro" })).toEqual([
      "kokoro is not available; cloned voices use chatterbox",
    ]);
  });
});

describe("tidyVoice and sameVoice", () => {
  test("defaults, empty lists and settings of another engine say nothing", () => {
    expect(
      tidyVoice(library({ warmth: 0, words: [], seed: 4, clarity: 2 }), "en"),
    ).toEqual(library({ clarity: 2 }));
    expect(
      tidyVoice(clone({ baseVoice: "am_michael" }, "native"), "en"),
    ).toEqual(clone());
    expect(tidyVoice(clone({ seed: 2 }, "clone"), "fr")).toEqual(
      clone({ seed: 2 }),
    );
  });

  test("the same voice, whatever the order of its samples and settings", () => {
    const swapped = {
      ...clone({ clarity: 1, warmth: 2 }),
      sampleAssetIds: [B, A],
    } as VoiceConfig;
    expect(
      sameVoice(clone({ warmth: 2, clarity: 1, seed: 9 }), swapped, "en"),
    ).toBe(true);
    expect(sameVoice(clone({ warmth: 2 }), swapped, "en")).toBe(false);
    expect(sameVoice(clone(), clone(undefined, "clone"), "en")).toBe(false);
    expect(sameVoice(clone(), clone(undefined, "clone"), "fr")).toBe(true);
    expect(sameVoice(library(), clone(), "en")).toBe(false);
  });
});

describe("speechKey: what the generated speech depends on", () => {
  const key = (voice: VoiceConfig, over: object = {}) =>
    speechKey({
      language: "en",
      text: "Hello.",
      voice,
      pace: DEFAULT_PACE,
      ...over,
    });
  const direct = (settings?: Settings) => clone(settings, "clone");

  test("the tone never changes it; a default written out does not either", () => {
    for (const make of [library, clone, direct]) {
      const tone = { warmth: 4, clarity: -2, noiseReduction: 20 };
      expect(key(make(tone))).toBe(key(make()));
      expect(key(make({ pauseMs: 200, words: [] }))).toBe(key(make()));
    }
    expect(key(direct({ seed: 0, stability: 50 }))).toBe(key(direct()));
    // A direct clone gets its speed and its pauses after the speech.
    expect(key(direct({ speed: 1.2, pauseMs: 300 }))).toBe(key(direct()));
    // At its own speed, a library voice does not follow the pace.
    expect(key(library({ speed: 1, pauseMs: 300 }))).toBe(
      key(library({ speed: 1 }), { pace: { minWpm: 100, maxWpm: 120 } }),
    );
  });

  test("everything that is heard in the speech does", () => {
    const words = [{ word: "git", say: "guitte" }];
    const keys = [
      key(library()),
      key(library({ speed: 1.1 })),
      key(library({ pauseMs: 300 })),
      key(library({ words })),
      key(library(), { text: "Bye." }),
      key(library(), { pace: { minWpm: 100, maxWpm: 120 } }),
      key({ ...library(), voice: "am_adam" } as VoiceConfig),
      key(clone()),
      key(clone({ baseVoice: "bm_george" })),
      key(clone({ reference: B })),
      key(direct()),
      key(direct({ expressiveness: 70 })),
      key(direct({ stability: 70 })),
      key(direct({ seed: 1 })),
      key(direct(), { language: "fr" }),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("speaking a text again (FR-VO-11)", () => {
  const aiden = asLibraryConfig("aiden");
  const seeded = (seed: number) => ({ ...aiden, settings: { seed } });
  const next = (before: VoiceConfig, voice: VoiceConfig, another = true) =>
    voiceAgain(before, voice, { language: "en", another });

  test("the same voice says it in its next variation, and a retry keeps the one it had", () => {
    expect(next(aiden, aiden)).toEqual(seeded(1));
    expect(next(seeded(1), aiden)).toEqual(seeded(2));
    expect(next(seeded(1), aiden, false)).toEqual(seeded(1));
    expect(next(aiden, aiden, false)).toEqual(aiden);
    // Past the last variation comes the first.
    expect(next(seeded(VOICE_RANGES.seed.max), aiden)).toEqual(aiden);
  });

  test("a variation the owner set since is heard first", () => {
    expect(next(seeded(1), seeded(5))).toEqual(seeded(5));
  });

  test("another voice, or one with no variations, speaks as it is", () => {
    const heart = asLibraryConfig("af_heart");
    expect(next(seeded(3), heart)).toEqual(heart);
    expect(next(heart, heart)).toEqual(heart);
    expect(next(heart, aiden)).toEqual(aiden);
  });
});
