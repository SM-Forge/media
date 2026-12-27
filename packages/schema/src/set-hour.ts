import { z } from "zod";
import { VideoSummary } from "./activity.js";
import { StartAt, VideoCreate } from "./api.js";
import { THUMBNAIL_STEP } from "./thumbnail-switch.js";
import type { Mode, StepKind } from "./common.js";

// A video that starts at a set hour (PRD FR-PL-12): it exists at once, its
// research starts then, and it runs on its own up to its final.

/** An hour further ahead than this is refused. */
export const START_WITHIN_DAYS = 7;

/** `PUT /api/videos/:id/start-at`. */
export const StartAtUpdate = z.strictObject({ startAt: StartAt });
export type StartAtUpdate = z.infer<typeof StartAtUpdate>;

/**
 * `POST /api/topics/:id/video`: as in `VideoCreate`; the body may be left out.
 * Without a title the video takes the topic's.
 */
export const TopicVideo = z
  .strictObject({
    title: VideoCreate.shape.title.optional(),
    startAt: StartAt.optional(),
  })
  .nullish()
  .transform((body) => body ?? {});
export type TopicVideo = z.infer<typeof TopicVideo>;

/** Its own modes when it is created (FR-PL-4); the owner changes them as any other. */
export const SET_HOUR_MODES: Partial<Record<StepKind, Mode>> = {
  research: "auto",
  script: "auto",
  storyboard: "auto",
  voice: "auto",
  preview: "auto",
  // The agent chooses; the owner can choose again before it is posted.
  ...(THUMBNAIL_STEP && { thumbnail: "auto" as const }),
  final: "manual",
};

/** Whether the video still waits for its hour. */
export const waitsForItsHour = (v: {
  status: string;
  startAt: unknown;
  startedAt: unknown;
}): boolean => v.status === "in_progress" && !!v.startAt && !v.startedAt;

/**
 * Where a video of the last night is. `finished`: its final can be watched.
 * `waiting`: at an earlier gate, for a usage limit, or for its start. The step
 * of a `failed` one says why.
 */
export const NightState = z.enum(["finished", "failed", "waiting", "making"]);
export type NightState = z.infer<typeof NightState>;

/** `GET /api/videos/last-night`, in the order of their hours. */
export const LastNight = z.array(VideoSummary.extend({ night: NightState }));
export type LastNight = z.infer<typeof LastNight>;
