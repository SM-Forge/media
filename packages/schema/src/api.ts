import { z } from "zod";
import { Channel } from "./channel.js";
import { VideoComment } from "./comments.js";
import { Id, Mode, StepKind, VideoStatus } from "./common.js";
import { Step, TopicInput } from "./steps.js";

export const Settings = z.strictObject({
  globalAuto: z.boolean(),
  /** Days per expiring TTL class (TRD §9). */
  ttlDays: z.strictObject({
    "14d": z.number().int().positive(),
    "60d": z.number().int().positive(),
  }),
  telegramChatRef: z.string().min(1).nullable(),
});
export type Settings = z.infer<typeof Settings>;
/** What the owner changes from the Settings page: global auto (PRD FR-PL-5). */
export const SettingsUpdate = Settings.pick({ globalAuto: true });
export type SettingsUpdate = z.infer<typeof SettingsUpdate>;
export const DEFAULT_SETTINGS: Settings = {
  globalAuto: false,
  ttlDays: { "14d": 14, "60d": 60 },
  telegramChatRef: null,
};

export const Video = z.strictObject({
  id: Id,
  channelId: Id,
  title: z.string().min(1),
  topic: TopicInput,
  status: VideoStatus,
  createdAt: z.iso.datetime(),
});
export type Video = z.infer<typeof Video>;

/** A row of the Studio's channel list (`GET /api/channels`). */
export const ChannelSummary = Channel.pick({
  id: true,
  slug: true,
  name: true,
  language: true,
  platforms: true,
  archivedAt: true,
  voiceVersionId: true,
});
export type ChannelSummary = z.infer<typeof ChannelSummary>;
export const ChannelList = z.array(ChannelSummary);

/** The query of `GET /api/videos`: newest first, optionally for one channel. */
export const VideoListQuery = z.strictObject({
  channelId: Id.optional(),
});
export type VideoListQuery = z.infer<typeof VideoListQuery>;

export const VideoCreate = z.strictObject({
  channelId: Id,
  title: z.string().min(1).max(120),
  topic: TopicInput,
});
export type VideoCreate = z.infer<typeof VideoCreate>;

/** `GET /api/videos/:id`: the video and every version of its steps, in pipeline order. */
export const VideoDetail = Video.extend({
  steps: z.array(Step),
  /** The video's own modes (FR-PL-4), also for steps that have not started. */
  modes: z.partialRecord(StepKind, Mode),
  /** The owner's timecoded comments (FR-PL-9), in the order of the video. */
  comments: z.array(VideoComment),
});
export type VideoDetail = z.infer<typeof VideoDetail>;

/** One line of a step diff (FR-PL-7): kept, added, or removed. */
export const DiffLine = z.strictObject({
  op: z.enum(["same", "add", "remove"]),
  text: z.string(),
});
export type DiffLine = z.infer<typeof DiffLine>;

/** `GET /api/steps/:id/diff`: this version's output against the previous version's. */
export const StepDiff = z.strictObject({
  previousVersion: z.number().int().min(1).nullable(),
  lines: z.array(DiffLine),
});
export type StepDiff = z.infer<typeof StepDiff>;

export const Health = z.strictObject({ status: z.literal("ok") });
export const ApiError = z.strictObject({
  error: z.string(),
  issues: z.array(z.string()).optional(),
});
