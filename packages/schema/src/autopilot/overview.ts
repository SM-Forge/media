import { z } from "zod";
import { Id } from "../common.js";
import { AutopilotMode, AutopilotPreset } from "./modes.js";
import { AutopilotForAll, AutopilotSettings } from "./settings.js";

export const ChannelAutopilot = z.strictObject({
  channelId: Id,
  on: z.boolean(),
  mode: AutopilotMode,
  /** What applies. */
  settings: AutopilotSettings,
  /** Which of the mode's settings the owner changed. */
  changed: z.array(AutopilotPreset.keyof()),
});
export type ChannelAutopilot = z.infer<typeof ChannelAutopilot>;

/** `GET /api/autopilot`, and the answer to every change of it. */
export const AutopilotOverview = z.strictObject({
  forAll: AutopilotForAll,
  channels: z.array(ChannelAutopilot),
});
export type AutopilotOverview = z.infer<typeof AutopilotOverview>;
