import { z } from "zod";
import { AUTOPILOT_MODE_LABELS, AutopilotMode } from "../modes.js";
import {
  AutopilotForAll,
  AutopilotSettingKey,
  type AutopilotSettingKey as Key,
} from "../settings.js";
import { kind, Nothing } from "./kind.js";

// What the owner sets (#396).

export const AUTOPILOT_SETTING_NAMES: Record<Key, string> = {
  ideas: "your own ideas",
  floor: "the points a topic needs",
  never: "what it must not touch",
  variety: "varied subjects",
  maxPerWeek: "videos a week",
  reserve: "the reserve",
  gentle: "the first videos that wait",
  byHand: "posting by hand",
  messages: "messages",
  quiet: "quiet at night",
  topic: "who picks the topic",
  script: "whether the script waits",
  storyboard: "whether the storyboard waits",
  voice: "whether the voice waits",
  thumbnail: "whether the thumbnail waits",
  make: "when videos are made",
  before: "what a finished video waits for",
  check: "what happens after a fault",
  sensitive: "what happens to a sensitive topic",
};
const named = (mode: AutopilotMode) => `“${AUTOPILOT_MODE_LABELS[mode]}”`;

export const settingsDecisions = {
  switched_on: kind(
    "you",
    z.strictObject({ mode: AutopilotMode }),
    ({ mode }) => ({
      text: "Switched the Autopilot on",
      why: `It works with ${named(mode)}.`,
    }),
  ),
  switched_off: kind("you", Nothing, () => ({
    text: "Switched the Autopilot off",
    why: "You start each video yourself.",
  })),
  mode_changed: kind(
    "you",
    z.strictObject({ from: AutopilotMode, to: AutopilotMode }),
    ({ from, to }) => ({
      text: `Changed the mode to ${named(to)}`,
      why: `It was ${named(from)}. What the mode presets starts anew; the other settings stay.`,
    }),
  ),
  settings_changed: kind(
    "you",
    z.strictObject({ keys: z.array(AutopilotSettingKey).min(1) }),
    ({ keys }) => ({
      text: "Changed the settings",
      why: `Changed: ${keys.map((k) => AUTOPILOT_SETTING_NAMES[k]).join(", ")}.`,
    }),
  ),
  for_all_changed: kind("you", AutopilotForAll, ({ dailyMax, weekShare }) => ({
    text: "Changed the settings for all channels",
    why: `At most ${dailyMax} a day, and no new video past ${weekShare} % of the AI’s week.`,
  })),
};
