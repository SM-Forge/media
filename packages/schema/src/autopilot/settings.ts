import { z } from "zod";
import { FreeText } from "../common.js";
import {
  AUTOPILOT_PRESET_KEYS,
  AUTOPILOT_PRESETS,
  AutopilotMode,
  AutopilotPreset,
  type AutopilotPresetKey,
} from "./modes.js";

// The Autopilot's settings of a channel, and those for all channels (#395).
// Sources, posting hours, notice, late hours and the order of the AIs are not
// here: they are settings of the channel already (ADR-M24).

const between = ([min, max]: readonly [number, number]) =>
  z.number().int().min(min).max(max);

/** The least and the most the owner can set. */
export const AUTOPILOT_RANGES = {
  floor: [50, 90],
  maxPerWeek: [1, 7],
  reserve: [0, 5],
  gentle: [0, 10],
  dailyMax: [1, 3],
  weekShare: [30, 90],
} as const;

/** Short texts, trimmed, each once whatever its capitals. */
const texts = (max: number, length: number) =>
  z
    .array(FreeText.trim().min(1).max(length))
    .max(max)
    .transform((all) => {
      const seen = new Map<string, string>();
      for (const t of all)
        if (!seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t);
      return [...seen.values()];
    });

/** The same in every mode, until the owner changes it. */
const AutopilotCommon = z.strictObject({
  /** The owner's own ideas, used in this order before anything found. */
  ideas: texts(50, 200),
  /** A found topic needs so many of 100 points. */
  floor: between(AUTOPILOT_RANGES.floor),
  /** What a topic must not be about. */
  never: texts(100, 60),
  /** Varied subjects, and none again within `SUBJECT_REST_DAYS`. */
  variety: z.boolean(),
  maxPerWeek: between(AUTOPILOT_RANGES.maxPerWeek),
  /** Finished videos kept for an hour that goes wrong. */
  reserve: between(AUTOPILOT_RANGES.reserve),
  /** The first videos of the channel that wait for a yes, in Full auto too. */
  gentle: between(AUTOPILOT_RANGES.gentle),
  /** The owner posts by hand, so videos are made without an account too. */
  byHand: z.boolean(),
  /** Telegram: when it needs the owner, also once a day, or about everything. */
  messages: z.enum(["need", "day", "all"]),
  /** Nothing between 22:00 and 07:00 (`QUIET_HOURS`). */
  quiet: z.boolean(),
});

export const AutopilotSettings = AutopilotCommon.extend(AutopilotPreset.shape);
export type AutopilotSettings = z.infer<typeof AutopilotSettings>;
export type AutopilotSettingKey = keyof AutopilotSettings;
export const AutopilotSettingKey = AutopilotSettings.keyof();

export const AUTOPILOT_DEFAULTS: Readonly<z.infer<typeof AutopilotCommon>> = {
  ideas: [],
  floor: 70,
  never: ["politics", "celebrity gossip", "health advice"],
  variety: true,
  maxPerWeek: 4,
  reserve: 0,
  gentle: 3,
  byHand: false,
  messages: "need",
  quiet: true,
};

/** How long a subject rests when `variety` is on. */
export const SUBJECT_REST_DAYS = 60;
/** On the clock of the channel. */
export const QUIET_HOURS = { from: "22:00", to: "07:00" } as const;

/** Only what differs from the mode's preset and from the defaults. */
export type AutopilotChanges = Partial<AutopilotSettings>;

/** What is stored of a channel. */
export interface AutopilotState {
  on: boolean;
  /** Kept while it is off, so that it can be prepared, and switched on again. */
  mode: AutopilotMode;
  changes: AutopilotChanges;
}

/** Every channel, old and new, until the owner switches it on. */
export const AUTOPILOT_OFF: Readonly<AutopilotState> = {
  on: false,
  mode: "show",
  changes: {},
};

/** What applies: the defaults, the mode's preset, then the owner's changes. */
export const autopilotSettings = ({
  mode,
  changes,
}: Pick<AutopilotState, "mode" | "changes">): AutopilotSettings => ({
  ...structuredClone(AUTOPILOT_DEFAULTS),
  ...AUTOPILOT_PRESETS[mode],
  ...changes,
});

/** The settings of the mode that the owner changed. */
export const changedFromMode = (
  mode: AutopilotMode,
  settings: AutopilotPreset,
): AutopilotPresetKey[] =>
  AUTOPILOT_PRESET_KEYS.filter(
    (k) => settings[k] !== AUTOPILOT_PRESETS[mode][k],
  );

/** The settings that are not the same in both. */
export const settingsThatDiffer = (
  a: AutopilotSettings,
  b: AutopilotSettings,
): AutopilotSettingKey[] =>
  AutopilotSettingKey.options.filter(
    (k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]),
  );

const pick = (from: AutopilotChanges, keys: AutopilotSettingKey[]) =>
  Object.fromEntries(keys.map((k) => [k, from[k]])) as AutopilotChanges;

/** What the owner had before their eyes: whether it is on, its mode and all settings. */
export const AutopilotSeen = z.strictObject({
  on: z.boolean(),
  mode: AutopilotMode,
  settings: AutopilotSettings,
});
export type AutopilotSeen = z.infer<typeof AutopilotSeen>;
export const seenAs = (
  { on, mode, settings }: AutopilotSeen,
  now: AutopilotSeen,
): boolean =>
  on === now.on &&
  mode === now.mode &&
  settingsThatDiffer(settings, now.settings).length === 0;

/** An Undo names the decision it takes back: it is refused (409) after a newer one. */
const Undoes = z.number().int().positive();
const changesSomething = (c: object) =>
  Object.keys(c).some((k) => k !== "from" && k !== "undoes");

/**
 * `PUT /api/channels/:id/autopilot`. A mode puts everything it presets back to
 * its own values, also when it is the mode already: that is the way back. The
 * other settings stay. `settings` counts after that. With `from`, the state it was
 * made from, it is refused (409) once another one is stored.
 */
export const AutopilotChange = z
  .strictObject({
    on: z.boolean(),
    mode: AutopilotMode,
    settings: AutopilotSettings.partial(),
    from: AutopilotSeen,
    undoes: Undoes,
  })
  .partial()
  .refine(changesSomething, {
    message: "nothing to change",
  });
export type AutopilotChange = z.infer<typeof AutopilotChange>;

export function changeAutopilot(
  state: Readonly<AutopilotState>,
  { on = state.on, mode, settings = {} }: AutopilotChange,
): AutopilotState {
  const to = mode ?? state.mode;
  const kept = mode
    ? pick(
        state.changes,
        AutopilotSettingKey.options.filter(
          (k) => k in state.changes && !(k in AUTOPILOT_PRESETS[mode]),
        ),
      )
    : state.changes;
  const wanted = autopilotSettings({
    mode: to,
    changes: { ...kept, ...settings },
  });
  const plain = autopilotSettings({ mode: to, changes: {} });
  return {
    on,
    mode: to,
    changes: pick(wanted, settingsThatDiffer(wanted, plain)),
  };
}

/**
 * Stored changes, checked again: another version of the Studio may have written
 * them. One that does not fit falls back to its default, and one of a mode's
 * settings to what "Ask me" does, never to something that asks less.
 */
export function readAutopilotChanges(stored: unknown): AutopilotChanges {
  const own = z.record(z.string(), z.unknown()).catch({}).parse(stored);
  const fits = AutopilotSettingKey.options.flatMap((k) => {
    if (!(k in own)) return [];
    const read = AutopilotSettings.shape[k].safeParse(own[k]);
    if (read.success) return [[k, read.data]];
    return k in AUTOPILOT_PRESETS.ask
      ? [[k, AUTOPILOT_PRESETS.ask[k as AutopilotPresetKey]]]
      : [];
  });
  return Object.fromEntries(fits) as AutopilotChanges;
}

/** The settings for all channels together. */
export const AutopilotForAll = z.strictObject({
  /** New videos a day, on all channels. */
  dailyMax: between(AUTOPILOT_RANGES.dailyMax),
  /** Percent of an AI's week; past it no new video starts by itself. */
  weekShare: between(AUTOPILOT_RANGES.weekShare),
});
export type AutopilotForAll = z.infer<typeof AutopilotForAll>;

export const DEFAULT_AUTOPILOT_FOR_ALL: Readonly<AutopilotForAll> = {
  dailyMax: 2,
  weekShare: 70,
};

/** `PUT /api/autopilot`. With `from`, refused (409) when what it changes is another since. */
export const AutopilotForAllChange = AutopilotForAll.partial()
  .extend({ from: AutopilotForAll.optional(), undoes: Undoes.optional() })
  .refine(changesSomething, {
    message: "nothing to change",
  });
export type AutopilotForAllChange = z.infer<typeof AutopilotForAllChange>;
