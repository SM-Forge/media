import {
  asLibraryConfig,
  DEFAULT_VOICE_SETTINGS,
  libraryVoice,
  LIBRARY_VOICES,
  sameVoice,
  speakingOf,
  tidyVoice,
  type CloneDelivery,
  type Language,
  type VoiceConfig,
  type VoiceSettings,
  type VoiceTake,
} from "@media/schema";

// The voice being tuned in the Voice Lab. It keeps the choices of both
// sources, so going from one to the other and back loses nothing.

export interface Draft {
  language: Language;
  source: VoiceConfig["source"];
  /** The library voice. */
  voice: string;
  delivery: CloneDelivery;
  /** The samples the clone imitates. */
  samples: string[];
  settings: VoiceSettings;
}

const firstVoice = (language: Language) =>
  LIBRARY_VOICES.find((v) => v.language === language)!.id;

export const newDraft = (
  source: Draft["source"],
  language: Language,
): Draft => ({
  language,
  source,
  voice: firstVoice(language),
  delivery: "native",
  samples: [],
  settings: {},
});

/** `draft` speaking as a saved voice or a take does; the other source's choices stay. */
export function withVoice(draft: Draft, config: VoiceConfig): Draft {
  const { source } = config;
  if (config.source === "library")
    return {
      ...draft,
      source,
      voice: config.voice,
      settings: config.settings ?? {},
    };
  // One reference among the samples is the same as only that sample.
  const { reference, ...settings } = config.settings ?? {};
  return {
    ...draft,
    source,
    delivery: config.delivery ?? "native",
    samples: reference ? [reference] : config.sampleAssetIds,
    settings,
  };
}

export const draftOf = (config: VoiceConfig, language: Language): Draft =>
  withVoice(newDraft(config.source, language), config);

export function configOf(draft: Draft): VoiceConfig {
  const { source, settings, language } = draft;
  return tidyVoice(
    source === "library"
      ? { ...asLibraryConfig(draft.voice), settings }
      : {
          source,
          engine: "chatterbox",
          sampleAssetIds: draft.samples,
          delivery: draft.delivery,
          settings,
        },
    language,
  );
}

/** The same voice in another language: a library voice gives way to one that speaks it. */
export const inLanguage = (draft: Draft, language: Language): Draft => ({
  ...draft,
  language,
  voice:
    libraryVoice(draft.voice)?.language === language
      ? draft.voice
      : firstVoice(language),
});

const voiceName = (id: string) => libraryVoice(id)?.name ?? id;

/** Who speaks, in a few words. */
export function speakerLine(voice: VoiceConfig, language: Language): string {
  if (voice.source === "library") return `AI voice · ${voiceName(voice.voice)}`;
  if (language === "fr") return "My voice";
  if (speakingOf(voice, language) === "clone")
    return "My voice · my own accent";
  const base = voice.settings?.baseVoice ?? DEFAULT_VOICE_SETTINGS.baseVoice;
  return `My voice · the accent of ${voiceName(base)}`;
}

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));
/** A setting as the page shows it. */
export const SHOWN = {
  speed: (n: number) => `${n.toFixed(2)}×`,
  pauseMs: (n: number) => `${n} ms`,
  warmth: signed,
  clarity: signed,
  noiseReduction: (n: number) =>
    n < 9 ? "Light" : n < 16 ? "Normal" : "Strong",
  expressiveness: (n: number) => `${n} %`,
  stability: (n: number) => `${n} %`,
};
const LABELS: Record<keyof typeof SHOWN, string> = {
  speed: "Speed",
  pauseMs: "Pauses",
  warmth: "Warmth",
  clarity: "Clarity",
  noiseReduction: "Noise reduction",
  expressiveness: "Expressiveness",
  stability: "Stability",
};

/** What is set on a voice, besides its defaults. */
export function settingsLine(voice: VoiceConfig, language: Language): string {
  const settings = tidyVoice(voice, language).settings ?? {};
  const parts = (Object.keys(LABELS) as (keyof typeof SHOWN)[]).flatMap((k) =>
    settings[k] === undefined ? [] : [`${LABELS[k]} ${SHOWN[k](settings[k])}`],
  );
  if (settings.seed) parts.push(`Variation ${settings.seed}`);
  const words = settings.words?.length ?? 0;
  if (words > 0) parts.push(`${words} ${words === 1 ? "word" : "words"}`);
  return parts.join(" · ") || "No changes to the voice";
}

/** What the player can change by itself while a take plays. */
export interface Tone {
  warmth: number;
  clarity: number;
  rate: number;
}
export const AS_MADE: Tone = { warmth: 0, clarity: 0, rate: 1 };

/**
 * What stands between a take and the voice as it is set now: nothing, a
 * tone and a speed the player can imitate, or something only a new take
 * lets the owner hear.
 */
export function since(
  take: Pick<VoiceTake, "voice" | "language">,
  config: VoiceConfig,
): { same: boolean; tone: Tone | null } {
  const { language } = take;
  if (sameVoice(take.voice, config, language))
    return { same: true, tone: AS_MADE };
  const was = take.voice.settings ?? {};
  const now = config.settings ?? {};
  const untoned = (voice: VoiceConfig): VoiceConfig => ({
    ...voice,
    settings: {
      ...voice.settings,
      warmth: undefined,
      clarity: undefined,
      speed: undefined,
    },
  });
  // Without a speed, the take follows a pace the player does not know.
  const paced = (was.speed === undefined) === (now.speed === undefined);
  if (!paced || !sameVoice(untoned(take.voice), untoned(config), language))
    return { same: false, tone: null };
  return {
    same: false,
    tone: {
      warmth: (now.warmth ?? 0) - (was.warmth ?? 0),
      clarity: (now.clarity ?? 0) - (was.clarity ?? 0),
      rate: (now.speed ?? 1) / (was.speed ?? 1),
    },
  };
}

/** What a library voice says when the owner listens to it before choosing. */
export function previewText(id: string): string {
  const voice = libraryVoice(id)!;
  return voice.language === "fr"
    ? `Bonjour, je suis ${voice.name}. Annule ton dernier commit en dix secondes.`
    : `Hi, I'm ${voice.name}. Undo your last commit in ten seconds.`;
}

/** What the owner tries a voice with, until they type their own. */
export const FIRST_LINE: Record<Language, string> = {
  en: "Press Control R, type two letters, and your last long command is back.",
  fr: "Appuie sur Contrôle R, tape deux lettres, et ta dernière commande revient.",
};

/** What a blind test says, until the owner changes it. */
export const BLIND_LINES: Record<Language, string[]> = {
  en: [
    FIRST_LINE.en,
    "You type the same git commands all day. Three aliases fix that.",
    "Wait, what does this error really mean?",
    "It takes ten seconds, and it saves you an hour every week.",
  ],
  fr: [
    FIRST_LINE.fr,
    "Tu tapes les mêmes commandes toute la journée. Trois alias règlent ça.",
    "Attends, elle veut dire quoi, cette erreur ?",
    "Ça prend dix secondes, et ça te fait gagner une heure par semaine.",
  ],
};

/** What the owner reads for a sample: about 30 s, with short and long sentences. */
export const TO_READ: Record<Language, string> = {
  en: "Hi. I explain developer tools in one minute, with one clear example each time. Today, we look at three commands that save me an hour every week. The first one is simple: it searches everything you have typed before. The second one? It undoes your last mistake, without losing your work. And the third one is my favourite, because it does the boring part for you. Try them today, and tell me which one you keep.",
  fr: "Salut. J'explique les outils des développeurs en une minute, avec un exemple clair à chaque fois. Aujourd'hui, on regarde trois commandes qui me font gagner une heure par semaine. La première est simple : elle cherche dans tout ce que tu as déjà tapé. La deuxième ? Elle annule ta dernière erreur, sans perdre ton travail. Et la troisième est ma préférée, parce qu'elle fait la partie ennuyeuse à ta place. Essaie-les, et dis-moi laquelle tu gardes.",
};
