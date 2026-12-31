import { z } from "zod";
import { AgentChoices, DEFAULT_AGENT_CHOICES } from "./agent-choices.js";
import { BrandKit, Channel } from "./channel.js";
import { VideoComment } from "./comments.js";
import { Id, Mode, StepKind, TtlClass, VideoStatus } from "./common.js";
import { appRepoProblem, Step, TopicInput } from "./steps.js";
import { VideoVoice } from "./voices.js";

export const Settings = z.strictObject({
  /** Days per expiring TTL class (TRD §9). */
  ttlDays: z.strictObject({
    "14d": z.number().int().positive(),
    "60d": z.number().int().positive(),
  }),
  telegramChatRef: z.string().min(1).nullable(),
  /** The Telegram messages about posts (PRD FR-CA-2, FR-NT-3). */
  postReminders: z.boolean(),
  /** The model and the effort of each kind of work (PRD FR-PL-11). */
  agents: AgentChoices,
});
export type Settings = z.infer<typeof Settings>;
/**
 * What the owner sets: the calendar's reminders (PRD FR-CA-2), the model and the effort of each kind of work (FR-PL-11).
 */
export const SettingsUpdate = Settings.pick({
  postReminders: true,
  agents: true,
})
  .partial()
  .refine((u) => Object.keys(u).length > 0, { message: "nothing to change" });
export type SettingsUpdate = z.infer<typeof SettingsUpdate>;
export const DEFAULT_SETTINGS: Settings = {
  ttlDays: { "14d": 14, "60d": 60 },
  telegramChatRef: null,
  postReminders: true,
  agents: DEFAULT_AGENT_CHOICES,
};

const Bytes = z.number().int().min(0);
/** `GET /api/system`: what the Studio is connected to, for the Settings page. Never a secret. */
export const SystemInfo = z.strictObject({
  /** Whether it sends Telegram messages (FR-NT-1). */
  telegram: z.boolean(),
  /** Last size-checked database copy. Null until one exists or without storage. */
  lastBackupAt: z
    .union([z.iso.datetime(), z.literal("unavailable")])
    .nullable()
    .optional(),
  /** Null without object storage. */
  storage: z
    .strictObject({
      bytes: z.record(TtlClass, Bytes),
      limitBytes: Bytes,
      /** From here the owner is told (TRD §9). */
      alertBytes: Bytes,
    })
    .nullable(),
});
export type SystemInfo = z.infer<typeof SystemInfo>;

/** An instant: the browser knows the owner's time zone, the Studio never guesses one. */
export const StartAt = z.iso.datetime({ offset: true });

export const Video = z.strictObject({
  id: Id,
  channelId: Id,
  title: z.string().min(1),
  topic: TopicInput,
  status: VideoStatus,
  createdAt: z.iso.datetime(),
  /** The hour it was set to start at (FR-PL-12); null: it started when it was created. */
  startAt: z.iso.datetime().nullable(),
  /** When such a video started, at its hour or because the owner did not wait for it. */
  startedAt: z.iso.datetime().nullable(),
});
export type Video = z.infer<typeof Video>;

/** A row of the Studio's channel list (`GET /api/channels`). */
export const ChannelSummary = Channel.pick({
  id: true,
  slug: true,
  name: true,
  language: true,
  platforms: true,
  ctaKeyword: true,
  archivedAt: true,
  deletingAt: true,
  pictureAssetId: true,
  voiceVersionId: true,
  agentOrder: true,
}).extend({
  palette: BrandKit.shape.palette,
  /** A STYLE.md written from its references waits for the owner (FR-CH-5). */
  styleToReview: z.boolean(),
  /** Part of the sample workspace (FR-UI-7): made up, and nothing runs in it. */
  sample: z.boolean(),
});
export type ChannelSummary = z.infer<typeof ChannelSummary>;
export const ChannelList = z.array(ChannelSummary);

/** The most videos one list returns: the newest. The page says so when it gets that many. */
export const VIDEO_LIST_LIMIT = 500;

/** The query of `GET /api/videos`: newest first, optionally for one channel. */
export const VideoListQuery = z.strictObject({
  channelId: Id.optional(),
});
export type VideoListQuery = z.infer<typeof VideoListQuery>;

export const VideoCreate = z.strictObject({
  channelId: Id,
  title: z.string().min(1).max(120),
  topic: TopicInput.superRefine((topic, ctx) => {
    const message = topic.type === "app" && appRepoProblem(topic.repo);
    if (message) ctx.addIssue({ code: "custom", path: ["repo"], message });
  }),
  /** An instant to start at (FR-PL-12); without it, the video starts now. */
  startAt: StartAt.optional(),
});
export type VideoCreate = z.infer<typeof VideoCreate>;

/** `GET /api/videos/:id`: the video and every version of its steps, in pipeline order. */
export const VideoDetail = Video.extend({
  steps: z.array(Step),
  /** The video's own modes (FR-PL-4), also for steps that have not started. */
  modes: z.partialRecord(StepKind, Mode),
  /** The voice chosen for this video only (FR-VO-11); null: the channel's. */
  voice: VideoVoice.nullable(),
  /** The owner's timecoded comments (FR-PL-9), in the order of the video. */
  comments: z.array(VideoComment),
  /**
   * V12-99: made before the thumbnail step, so it has none and gets none: its
   * cover is the title card of its pack. The pages leave the step out.
   */
  noThumbnailStep: z.literal(true).optional(),
});
export type VideoDetail = z.infer<typeof VideoDetail>;

/** One line of a step diff (FR-PL-7): kept, added, or removed. */
export const DiffLine = z.strictObject({
  op: z.enum(["same", "add", "remove"]),
  text: z.string(),
});
export type DiffLine = z.infer<typeof DiffLine>;

/**
 * `GET /api/steps/:id/diff`: this version's output against the previous
 * version's, in words. `lines` is null when one of the two cannot be read: it
 * made nothing, or it has an older form.
 */
export const StepDiff = z.strictObject({
  previousVersion: z.number().int().min(1).nullable(),
  lines: z.array(DiffLine).nullable(),
});
export type StepDiff = z.infer<typeof StepDiff>;

export const Health = z.strictObject({ status: z.literal("ok") });
export const ApiError = z.strictObject({
  error: z.string(),
  issues: z.array(z.string()).optional(),
});
