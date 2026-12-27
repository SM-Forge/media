import { z } from "zod";
import { AssetKind, Id, VideoStatus } from "./common.js";

// The storage page (V12-94): what takes the space, freeing it, keeping a film.

const Bytes = z.number().int().min(0);
const Day = z.iso.datetime().nullable();

/** The files of one kind that one video holds, or that no video does. */
export const StoragePart = z.strictObject({
  /** Null: files of a channel, of a voice or of the library. */
  videoId: Id.nullable(),
  /** Null: files every channel shares. */
  channelId: Id.nullable(),
  kind: AssetKind,
  files: z.number().int().min(1),
  bytes: Bytes,
  /** When the first and the last of them expire; null: they stay. */
  firstExpiry: Day,
  lastExpiry: Day,
});
export type StoragePart = z.infer<typeof StoragePart>;

export const StorageVideo = z.strictObject({
  id: Id,
  title: z.string().min(1),
  status: VideoStatus,
  /** In the calendar, and not posted yet on every platform. */
  planned: z.boolean(),
  /** Its film stays past its 60 days. */
  kept: z.boolean(),
});
export type StorageVideo = z.infer<typeof StorageVideo>;

/** `GET /api/storage`: `bytes` is the sum of `parts`, and the total of `GET /api/system`. */
export const StorageOverview = z.strictObject({
  bytes: Bytes,
  limitBytes: Bytes,
  alertBytes: Bytes,
  /** Where the total settles at the pace of the last `days`; null: too little history. */
  heading: z
    .strictObject({ days: z.number().int().min(1), bytes: Bytes })
    .nullable(),
  parts: z.array(StoragePart),
  videos: z.array(StorageVideo),
  channels: z.array(z.strictObject({ id: Id, name: z.string() })),
});
export type StorageOverview = z.infer<typeof StorageOverview>;

/** `POST /api/storage/free`; with `check`, it only answers what would go. */
export const StorageFree = z.strictObject({
  videoIds: z.array(Id).min(1).max(1_000),
  check: z.boolean().default(false),
});
export type StorageFree = z.input<typeof StorageFree>;

export const StorageFreed = z.strictObject({
  bytes: Bytes,
  /** Files of these videos that something else uses: they stay. */
  sharedBytes: Bytes,
});
export type StorageFreed = z.infer<typeof StorageFreed>;

export const FilmKeep = z.strictObject({ keep: z.boolean() });

/** `GET /api/videos/:id/files`: what is still stored of a video. */
export const VideoFiles = z.strictObject({
  bytes: Bytes,
  /** Finished or discarded, and what it made is not stored any more. */
  gone: z.boolean(),
  film: z
    .strictObject({ bytes: Bytes, kept: z.boolean(), expiresAt: Day })
    .nullable(),
});
export type VideoFiles = z.infer<typeof VideoFiles>;
