import { z } from "zod";
import { Id } from "../common.js";
import { PostingOverview } from "../posting.js";
import { AutopilotMode, AutopilotPreset } from "./modes.js";
import { AutopilotForAll, AutopilotSettings } from "./settings.js";

const When = z.iso.datetime().nullable();

export const ChannelAutopilot = z.strictObject({
  channelId: Id,
  on: z.boolean(),
  mode: AutopilotMode,
  /** What applies. */
  settings: AutopilotSettings,
  /** Which of the mode's settings the owner changed. */
  changed: z.array(AutopilotPreset.keyof()),
  /** The owner stopped this channel. The Stop for all is `stop`. */
  stoppedAt: When,
  /** It paused itself after `FAILURES_BEFORE_PAUSE` failed videos in a row. */
  pausedAt: When,
  /** Failed videos in a row until now. */
  failures: z.number().int().min(0),
});
export type ChannelAutopilot = z.infer<typeof ChannelAutopilot>;

/** `GET /api/autopilot`, and the answer to every change of it. */
export const AutopilotOverview = z.strictObject({
  forAll: AutopilotForAll,
  /** The one Stop. */
  stop: z.strictObject({
    /** Since when everything is stopped; null: it is not. */
    at: When,
    /** Videos that do not go on now, because of a Stop for all or of their channel. */
    held: z.number().int().min(0),
    /** What should not go out, and a platform has not given back yet. */
    left: PostingOverview.shape.stuck,
  }),
  /** New videos of the owner's day, over all channels. */
  today: z.strictObject({
    day: z.iso.date(),
    /** Whose midnight it is: that of the oldest channel with posting hours. */
    timeZone: z.string(),
    /** Started by the Autopilot; only these count against `forAll.dailyMax`. */
    started: z.number().int().min(0),
    /** Started by the owner. They never count, and the maximum never stops them. */
    byHand: z.number().int().min(0),
  }),
  channels: z.array(ChannelAutopilot),
  /**
   * Of a change of settings: the decision it wrote down, for its Undo; null: it
   * changed nothing. The rest is read after it, and can be newer.
   */
  decision: z.number().int().positive().nullable().optional(),
});
export type AutopilotOverview = z.infer<typeof AutopilotOverview>;

/** `PUT /api/autopilot/stop` for everything, `PUT /api/channels/:id/autopilot/stop` for one channel. */
export const AutopilotStop = z.strictObject({
  stopped: z.boolean(),
  /**
   * To go on: the Stop the owner saw, by its beginning (null: only the posting
   * was stopped). It ends that one, and is refused when there is another since.
   */
  shown: z.iso.datetime().nullable().optional(),
});
/** `PUT /api/channels/:id/autopilot/pause`: only the owner ends a pause; it begins by itself. */
export const AutopilotPause = z.strictObject({
  paused: z.literal(false),
  /** The pause the owner saw. */
  shown: z.iso.datetime().optional(),
});
