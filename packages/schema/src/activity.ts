import { AiLimits } from "./ai-limits.js";
import { z } from "zod";
import { AgentId, Id, Mode, Platform, StepKind, StepStatus } from "./common.js";
import { Video } from "./api.js";
import { JobKind } from "./jobs.js";
import { FailCause, StepFailure } from "./steps.js";

// What is happening and what happened (PRD FR-PL-10, FR-UI-3, FR-UI-4,
// FR-NT-2; TRD §4.2, §5): the running jobs, the workers and the events.

/** What a running job is doing now, in the worker's own steps. */
export const JobPhase = z.enum([
  "working",
  "searching",
  "reading",
  "writing",
  "sources",
  "cloning",
  "speaking",
  "polishing",
  "timing",
  "mouth",
  "rendering",
  "mixing",
  "checking",
  "collecting",
  "reviewing",
  "drawing",
  "listening",
  "cover",
  "uploading",
  "measuring",
]);
export type JobPhase = z.infer<typeof JobPhase>;

export const PHASE_LABELS: Record<JobPhase, string> = {
  working: "The agent is working",
  searching: "Searching the web",
  reading: "Reading the files",
  writing: "Writing the answer",
  sources: "Reading the sources",
  cloning: "Preparing the cloned voice",
  speaking: "Speaking the script",
  polishing: "Polishing the sound",
  timing: "Timing the words",
  mouth: "Shaping the mouth",
  rendering: "Rendering the video",
  mixing: "Mixing the voice and the sounds",
  checking: "Checking the result",
  collecting: "Collecting what to show",
  reviewing: "Looking at its own work",
  drawing: "Drawing a scene",
  listening: "Listening for the right sounds",
  cover: "Drawing the cover",
  uploading: "Uploading",
  measuring: "Measuring the reference videos",
};

/** The name of a site, never the address of a page: that could carry anything (NFR-5). */
export const SiteName = z
  .string()
  .max(253)
  .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);

export const JobProgress = z.object({
  phase: JobPhase,
  /** The agent at work, when the phase is an agent's. */
  agent: AgentId.optional(),
  /** Only where it is measured (the render), never a guess. */
  percent: z.number().int().min(0).max(100).optional(),
  /** The site whose page the agent reads now. */
  site: SiteName.optional(),
  /** How many pages of the web it has read. */
  pages: z.number().int().min(1).max(9_999).optional(),
  /** The agent that reached its usage limit, when `agent` took over from it. */
  tookOverFrom: AgentId.optional(),
});
export type JobProgress = z.infer<typeof JobProgress>;

export const WorkerInfo = z.object({
  runtime: z.enum(["macos-gpu", "linux-cpu"]),
  /** The commit it runs, when it knows it (V12-12). */
  commit: z
    .string()
    .regex(/^[0-9a-f]{7,40}$/)
    .optional(),
  /** It takes the earlier drawings in a storyboard's input; one from before V12-52 would refuse the job. */
  keepsDrawings: z.literal(true).optional().catch(undefined),
  /** The same for the earlier sounds in a preview's input (V12-55). */
  keepsSounds: z.literal(true).optional().catch(undefined),
  /** It takes `redraw` in a final's input (V12-59). */
  takesRedraw: z.literal(true).optional().catch(undefined),
  /** It saves a storyboard's plan first and takes each drawing as a job (V12-62). */
  drawsApart: z.literal(true).optional().catch(undefined),
  /** It checks and saves the silent film ahead of the final (V12-64). */
  drawsAhead: z.literal(true).optional().catch(undefined),
  /** It makes thumbnails (V12-99); one from before would refuse the job. */
  makesThumbnails: z.literal(true).optional().catch(undefined),
  /** It takes `cover` in a publish pack's input (V12-99). */
  takesCover: z.literal(true).optional().catch(undefined),
  /** It measures whether a film is broken, and takes `weighs` in a research's input (V14-7). */
  measures: z.literal(true).optional().catch(undefined),
  /**
   * Whether it has the login of each AI, asked of the AI's own program (POC-7).
   * One it cannot tell is left out, like all of them by a worker from before.
   */
  logins: z
    .object({
      "claude-cli": z.boolean().optional(),
      "codex-cli": z.boolean().optional(),
    })
    .optional()
    .catch(undefined),
});
export type WorkerInfo = z.infer<typeof WorkerInfo>;
export type WorkerLogins = NonNullable<WorkerInfo["logins"]>;

/**
 * Whether this worker reads that AI's limits: because it says it has the login.
 * One that does not say is taken as before: the Mac has it, a container does not.
 */
export const hasLogin = (
  info: WorkerInfo | undefined,
  agent: keyof WorkerLogins,
): boolean => info?.logins?.[agent] ?? info?.runtime === "macos-gpu";

/*
 * The worker and the Studio are updated one after the other. So a claim or a
 * heartbeat with details this Studio does not know still counts: the details
 * are dropped, never the call.
 */
export const ClaimRequest = z
  .object({
    worker: WorkerInfo.optional().catch(undefined),
    limits: AiLimits.optional().catch(undefined),
  })
  .catch({});
export const HeartbeatRequest = z
  .object({
    progress: JobProgress.optional().catch(undefined),
    /** As in `CompleteRequest`. */
    attempt: z.number().int().min(1).optional().catch(undefined),
  })
  .catch({});

export const WorkerStatus = z.strictObject({
  id: z.string().min(1),
  runtime: z.string().nullable(),
  commit: z.string().nullable(),
  state: z.enum(["busy", "idle", "offline"]),
  lastSeenAt: z.iso.datetime(),
});
export type WorkerStatus = z.infer<typeof WorkerStatus>;

/** A job that has not finished: a step's, a trend scan's, a voice test's or a STYLE.md's. */
export const ActiveJob = z.strictObject({
  kind: JobKind,
  /** Null for a voice test: a voice belongs to no channel. */
  channelId: Id.nullable(),
  channelName: z.string().nullable(),
  videoId: Id.nullable(),
  videoTitle: z.string().nullable(),
  stepId: Id.nullable(),
  stepVersion: z.number().int().min(1).nullable(),
  scanId: Id.nullable(),
  takeId: Id.nullable(),
  styleRunId: Id.nullable(),
  /** `queued`: no worker has it yet; `paused`: a usage limit, until `retryAt`. */
  state: z.enum(["queued", "running", "paused"]),
  attempt: z.number().int().min(1).nullable(),
  startedAt: z.iso.datetime().nullable(),
  phase: JobPhase.nullable(),
  percent: z.number().int().min(0).max(100).nullable(),
  agent: AgentId.nullable(),
  /** These three as in `JobProgress`. */
  site: SiteName.nullable(),
  pages: z.number().int().min(1).nullable(),
  tookOverFrom: AgentId.nullable(),
  retryAt: z.iso.datetime().nullable(),
});
export type ActiveJob = z.infer<typeof ActiveJob>;

/** `GET /api/status`. */
export const StudioStatus = z.strictObject({
  workers: z.array(WorkerStatus),
  jobs: z.array(ActiveJob),
  /** The worker last heard from is a server, which never sleeps (POC-7). */
  server: z.literal(true).optional(),
});
export type StudioStatus = z.infer<typeof StudioStatus>;

/** The step a video is at: the first one not approved, or its last one. */
export const CurrentStep = z.strictObject({
  id: Id,
  kind: StepKind,
  version: z.number().int().min(1),
  status: StepStatus,
  failure: StepFailure.shape.reason.nullable(),
  cause: FailCause.optional(),
  /** When it last changed: at a gate, since when the owner is waited for. */
  since: z.iso.datetime(),
});
export type CurrentStep = z.infer<typeof CurrentStep>;

/** A row of `GET /api/videos`. */
export const VideoSummary = Video.extend({
  step: CurrentStep.nullable(),
  /** The latest version of every step that started, in pipeline order. */
  steps: z.array(CurrentStep.pick({ kind: true, status: true })),
  /** Of the final, or of the voice until there is one. */
  durationMs: z.number().int().positive().nullable(),
  /** The cover of its publish pack, until the pack expires. */
  coverAssetId: Id.nullable(),
  /**
   * V12-102: the chosen thumbnail, a JPEG. It stays as long as the video is
   * listed; null for a video without one, which shows its `coverAssetId`.
   */
  thumbnailAssetId: Id.nullable(),
});
export type VideoSummary = z.infer<typeof VideoSummary>;
export const VideoList = z.array(VideoSummary);

export const EventType = z.enum([
  "video_created",
  "video_deleted",
  "video_files_deleted",
  "video_film_kept",
  "video_start_moved",
  "video_started",
  "video_done",
  "video_rejected",
  "job_started",
  "attempt_failed",
  "gate_opened",
  "step_auto_approved",
  "step_kept",
  "step_approved",
  "step_edited",
  "step_regenerated",
  "step_retried",
  "step_cancelled",
  "step_failed",
  "step_mode_changed",
  "video_voice_changed",
  "usage_limit",
  "scan_started",
  "scan_done",
  "scan_paused",
  "scan_failed",
  "scan_cancelled",
  "topic_dismissed",
  "topic_restored",
  "channel_created",
  "channel_imported",
  "channel_updated",
  "channel_archived",
  "channel_restored",
  "channel_deleted",
  "style_started",
  "style_attempt_failed",
  "style_ready",
  "style_paused",
  "style_failed",
  "style_cancelled",
  "style_used",
  "style_dismissed",
  "avatar_saved",
  "avatar_approved",
  "voice_created",
  "voice_version_saved",
  "voice_deleted",
  "voice_assigned",
  "voice_test_done",
  "library_item_added",
  "library_item_deleted",
  "sound_banned",
  "sound_unbanned",
  "post_planned",
  "post_moved",
  "post_removed",
  /** Its platform is not on the channel's list any more (FR-PO-12). */
  "post_stopped",
  "post_due",
  "post_published",
  "post_asked",
  "post_failed",
  "post_stuck",
  "account_problem",
  "post_reminders_changed",
  "sample_added",
  "sample_removed",
  /**
   * Only read: lines from before V14-8, when a switch made every step pass its
   * gate. The last one is of the Studio (`system`), as Autopilot replaced it.
   */
  "global_auto_changed",
  "autopilot_paused",
  "autopilot_asked",
  "storage_high",
]);
export type EventType = z.infer<typeof EventType>;

export const Actor = z.enum(["owner", "agent", "worker", "system"]);
export type Actor = z.infer<typeof Actor>;

/**
 * The events of the notification centre (FR-NT-2): those of FR-NT-1, a
 * STYLE.md that waits for the owner's review or that failed (FR-CH-5), and a
 * post of the calendar that is due (FR-CA-2), or that the Studio cannot send
 * or take back alone (FR-PO-5 to FR-PO-7), and a channel whose Autopilot paused
 * itself (FR-AP-3).
 */
export const NOTIFICATION_TYPES = [
  "gate_opened",
  "video_done",
  "step_failed",
  "usage_limit",
  "storage_high",
  "style_ready",
  "style_failed",
  "post_due",
  "post_asked",
  "post_failed",
  "post_stuck",
  "account_problem",
  "autopilot_paused",
  "autopilot_asked",
] as const satisfies readonly EventType[];

/**
 * The only details an event may hold. There is no free text on purpose: an
 * error, a comment or a prompt could carry a secret or a presigned URL
 * (NFR-5). The page the event links to shows those.
 */
export const EventData = z.strictObject({
  reason: StepFailure.shape.reason.optional(),
  cause: FailCause.optional(),
  attempt: z.number().int().min(1).optional(),
  retryAt: z.iso.datetime().optional(),
  mode: Mode.nullable().optional(),
  on: z.boolean().optional(),
  topics: z.number().int().min(0).optional(),
  bytes: z.number().int().min(0).optional(),
  platforms: z.array(Platform).optional(),
  /**
   * `post_asked`: it needs a yes, it goes out unless it is stopped, it is late,
   * or nobody knows if it is online. `account_problem`: its access ends soon.
   */
  why: z
    .enum([
      ...(["late", "unsure", "yes", "stop", "ends"] as const),
      // `autopilot_asked`: a topic to pick, or the guardrail that stopped it.
      ...(["topic", "no_topic", "sensitive", "limits"] as const),
      ...(["week_share", "account", "asleep"] as const),
    ])
    .optional(),
  /** The other step that waits for the owner too, when this one reaches its gate. */
  beside: StepKind.optional(),
  /** When a post is planned, or a video starts (FR-PL-12). */
  plannedAt: z.iso.datetime().optional(),
  /** The version of a named voice or of an avatar. */
  version: z.number().int().min(1).optional(),
  /** The name of a channel, a voice or a library item, which may be deleted since. */
  name: z.string().max(200).optional(),
});
export type EventData = z.infer<typeof EventData>;

export const StudioEvent = z.strictObject({
  id: z.number().int().positive(),
  at: z.iso.datetime(),
  type: EventType,
  actor: Actor,
  agent: AgentId.nullable(),
  channelId: Id.nullable(),
  channelName: z.string().nullable(),
  videoId: Id.nullable(),
  videoTitle: z.string().nullable(),
  stepKind: StepKind.nullable(),
  stepVersion: z.number().int().min(1).nullable(),
  data: EventData,
  /** Always true for an event that is not a notification. */
  read: z.boolean(),
});
export type StudioEvent = z.infer<typeof StudioEvent>;

/** `GET /api/events`: newest first; `before` is the `next` of the previous page. */
export const EventQuery = z.strictObject({
  channelId: Id.optional(),
  videoId: Id.optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type EventQuery = z.infer<typeof EventQuery>;
export const EventPage = z.strictObject({
  events: z.array(StudioEvent),
  next: z.number().int().positive().nullable(),
});
export type EventPage = z.infer<typeof EventPage>;

/** `GET /api/notifications`: the latest ones, and how many are unread in all. */
export const Notifications = z.strictObject({
  unread: z.number().int().min(0),
  events: z.array(StudioEvent),
});
export type Notifications = z.infer<typeof Notifications>;

/** Marks one notification read, or every one up to an id: later ones stay unread. */
export const NotificationsRead = z.union([
  z.strictObject({ id: z.number().int().positive() }),
  z.strictObject({ upTo: z.number().int().positive() }),
]);
export type NotificationsRead = z.infer<typeof NotificationsRead>;

/** Takes every notification up to an id out of the centre; the activity log keeps them. */
export const NotificationsClear = z.strictObject({
  upTo: z.number().int().positive(),
});
export type NotificationsClear = z.infer<typeof NotificationsClear>;
/** Undoes one clear: its time says which. */
export const NotificationsRestore = z.strictObject({
  clearedAt: z.iso.datetime(),
});
export type NotificationsRestore = z.infer<typeof NotificationsRestore>;
export const NotificationsCleared = Notifications.extend(
  NotificationsRestore.shape,
);
export type NotificationsCleared = z.infer<typeof NotificationsCleared>;
