import { z } from "zod";
import { AgentChoices, knownChoices } from "./agent-choices.js";
import { AssetKind, Id, Sha256 } from "./common.js";
import { FailCause } from "./steps.js";

// Worker ↔ Studio API payloads (TRD §4.2). The worker pulls; it never holds
// database or storage credentials.

export const JobKind = z.enum([
  "research",
  "script",
  "storyboard",
  "voice",
  "preview",
  "final",
  "publish_pack",
  "trend_scan",
  "voice_test",
  "style",
  "drawing",
  "pictures",
  "thumbnail",
]);
export type JobKind = z.infer<typeof JobKind>;

/** Jobs of different lanes run side by side; a worker claims from one (TRD §7, ADR-M17). */
export const Lane = z.enum(["ai", "voice", "render"]);
export type Lane = z.infer<typeof Lane>;

/** The job kinds that run a pipeline step. A drawing is a part of one; the others belong to no video. */
export const StepJobKind = JobKind.exclude([
  "trend_scan",
  "voice_test",
  "style",
  "drawing",
  "pictures",
]);
export type StepJobKind = z.infer<typeof StepJobKind>;

/** Queue payload of a step job; it is idempotent on (stepId, stepVersion). */
export const StepJobPayload = z.strictObject({
  stepId: Id,
  stepVersion: z.number().int().min(1),
});
export type StepJobPayload = z.infer<typeof StepJobPayload>;

/** Queue payload of a trend scan (PRD FR-TP-2): the scan row holds its input. */
export const ScanJobPayload = z.strictObject({ scanId: Id });
export type ScanJobPayload = z.infer<typeof ScanJobPayload>;

/** Queue payload of a test take of the Voice Lab (PRD FR-VO-7). */
export const TakeJobPayload = z.strictObject({ takeId: Id });
export type TakeJobPayload = z.infer<typeof TakeJobPayload>;

/** Queue payload of a STYLE.md from reference videos (PRD FR-CH-5). */
export const StyleJobPayload = z.strictObject({ styleRunId: Id });
export type StyleJobPayload = z.infer<typeof StyleJobPayload>;

/** Queue payload of one drawing of a storyboard step (V12-62). */
export const DrawingJobPayload = StepJobPayload.extend({
  sceneId: z.string().min(1),
});
export type DrawingJobPayload = z.infer<typeof DrawingJobPayload>;

/** Optional silent render for this video, tied to its approved voice. */
export const PicturesJobPayload = z.strictObject({
  picturesFor: Id,
  voiceId: Id,
  previewId: Id,
});
export type PicturesJobPayload = z.infer<typeof PicturesJobPayload>;

export const JobPayload = z.union([
  PicturesJobPayload,
  StepJobPayload,
  DrawingJobPayload,
  ScanJobPayload,
  TakeJobPayload,
  StyleJobPayload,
]);
export type JobPayload = z.infer<typeof JobPayload>;

const claimed = {
  id: z.string().min(1),
  attempt: z.number().int().min(1),
  input: z.unknown(),
  /** On a retry, why the previous attempt failed, so the agent can do better (FR-SB-1). */
  lastFailure: z.string().max(4000).optional(),
  /**
   * The model and the effort of each kind of work, as the owner has them now
   * (FR-PL-11). A model this worker does not know is dropped, not refused: a
   * Studio and a worker are never updated at the same moment. For the same
   * reason a kind of work only one of them knows changes nothing for the others.
   */
  agents: z.preprocess(knownChoices, AgentChoices).optional().catch(undefined),
};

export const ClaimedJob = z.union([
  z.strictObject({
    ...claimed,
    kind: StepJobKind,
    stepId: Id,
    stepVersion: z.number().int().min(1),
  }),
  z.strictObject({
    ...claimed,
    kind: z.literal("trend_scan"),
    scanId: Id,
  }),
  z.strictObject({
    ...claimed,
    kind: z.literal("voice_test"),
    takeId: Id,
  }),
  z.strictObject({
    ...claimed,
    kind: z.literal("style"),
    styleRunId: Id,
  }),
  z.strictObject({
    ...claimed,
    kind: z.literal("pictures"),
  }),
  z.strictObject({
    ...claimed,
    kind: z.literal("drawing"),
    stepId: Id,
    stepVersion: z.number().int().min(1),
  }),
]);
export type ClaimedJob = z.infer<typeof ClaimedJob>;

/**
 * The answer to a claim. A Studio from before V12-50 refuses a completion or a
 * failure with a field it does not know, and the worker is updated first: it
 * names `attempt` only after `reportsAttempt`. Kept beside `job`, which an
 * older worker reads strictly.
 */
export const ClaimResponse = z.object({
  job: ClaimedJob,
  reportsAttempt: z.boolean().optional(),
});
/**
 * On the answer to a claim, with a job or without: the instant until which the
 * worker keeps its Mac awake, because a video waits for its hour, or
 * was paused by a usage limit after it (FR-PL-12).
 */
export const AWAKE_UNTIL_HEADER = "x-awake-until";
export type ClaimResponse = z.infer<typeof ClaimResponse>;

/**
 * The attempt a report is about (`ClaimedJob.attempt`): the Studio ignores one
 * that is no longer the job's (TRD §6). Optional for one release. A worker
 * sends it only when the claim said the Studio knows it (`ClaimResponse`).
 */
const attempt = z.number().int().min(1).optional();

export const CompleteRequest = z.strictObject({
  output: z.unknown(),
  assetIds: z.array(Id),
  attempt,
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
    /** Only when trying again cannot help. One this Studio does not know is dropped, not refused. */
    cause: FailCause.optional().catch(undefined),
    attempt,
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

/** A claimed job that runs a pipeline step, or draws a part of one. */
export type StepClaimedJob = Extract<ClaimedJob, { stepId: string }>;
