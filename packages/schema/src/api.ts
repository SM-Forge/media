import { z } from "zod";
import { Id, VideoStatus } from "./common.js";
import { TopicInput } from "./steps.js";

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

export const VideoCreate = z.strictObject({
  channelId: Id,
  title: z.string().min(1).max(120),
  topic: TopicInput,
});
export type VideoCreate = z.infer<typeof VideoCreate>;

export const Health = z.strictObject({ status: z.literal("ok") });
export const ApiError = z.strictObject({
  error: z.string(),
  issues: z.array(z.string()).optional(),
});
