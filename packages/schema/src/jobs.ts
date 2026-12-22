import { z } from "zod";
import { AssetKind, Id, Sha256 } from "./common.js";

// Worker ↔ Studio API payloads (TRD §4.2). The worker pulls; it never holds
// database or storage credentials.

export const JobKind = z.enum([
  "research",
  "script",
  "storyboard",
  "voice",
  "final",
  "publish_pack",
  "trend_scan",
]);
export type JobKind = z.infer<typeof JobKind>;

/** Queue payload; a job is idempotent on (stepId, stepVersion). */
export const JobPayload = z.strictObject({
  stepId: Id,
  stepVersion: z.number().int().min(1),
});
export type JobPayload = z.infer<typeof JobPayload>;

export const ClaimedJob = z.strictObject({
  id: z.string().min(1),
  kind: JobKind,
  stepId: Id,
  stepVersion: z.number().int().min(1),
  attempt: z.number().int().min(1),
  input: z.unknown(),
  /** On a retry, why the previous attempt failed, so the agent can do better (FR-SB-1). */
  lastFailure: z.string().max(4000).optional(),
});
export type ClaimedJob = z.infer<typeof ClaimedJob>;

export const CompleteRequest = z.strictObject({
  output: z.unknown(),
  assetIds: z.array(Id),
});
export type CompleteRequest = z.infer<typeof CompleteRequest>;

export const FailReason = z.enum([
  "usage_limit",
  "invalid_output",
  "timeout",
  "error",
]);
export const FailRequest = z
  .strictObject({
    reason: FailReason,
    detail: z.string().max(4000),
    retryAt: z.iso.datetime().optional(),
  })
  .refine((f) => f.reason !== "usage_limit" || f.retryAt !== undefined, {
    message: "a usage-limit failure needs retryAt",
    path: ["retryAt"],
  });
export type FailRequest = z.infer<typeof FailRequest>;

/** Uploads are limited to 2 GiB per object. */
export const AssetCreateRequest = z.strictObject({
  kind: AssetKind,
  bytes: z
    .number()
    .int()
    .positive()
    .max(2 * 1024 ** 3),
  sha256: Sha256,
  mime: z.string().regex(/^[a-z]+\/[a-z0-9.+-]+$/),
  /** Worker uploads: the job the asset belongs to (its video and channel). */
  jobId: Id.optional(),
  /** Owner uploads: the channel, or none for a global asset. */
  channelId: Id.optional(),
});
export type AssetCreateRequest = z.infer<typeof AssetCreateRequest>;

export const AssetCreateResponse = z.strictObject({
  assetId: Id,
  uploadUrl: z.url(),
});
export type AssetCreateResponse = z.infer<typeof AssetCreateResponse>;

export const AssetUrlResponse = z.strictObject({
  url: z.url(),
  expiresAt: z.iso.datetime(),
});
export type AssetUrlResponse = z.infer<typeof AssetUrlResponse>;
