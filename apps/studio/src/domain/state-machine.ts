import type { Mode, StepStatus } from "@media/schema";

// Step state machine (TRD §6). Pure: the caller loads the step, applies the
// event, and persists the result with its effects in one transaction.

export type StepEvent =
  /** A job was queued for the step (steps with a job). */
  | { type: "queued" }
  /** The worker completed the job; `mode` is the step's effective mode (FR-PL-4). */
  | { type: "completed"; mode: Mode }
  /** The job failed; `retry` comes from retryDecision(). */
  | { type: "failed"; retry: boolean }
  /** Every agent in the channel's order hit its usage limit. */
  | { type: "usage_limited" }
  /** The usage-limit reset time was reached. */
  | { type: "usage_reset" }
  /** Owner gate actions (FR-PL-3). */
  | { type: "approve" }
  | { type: "edit" }
  /** They take one of its results, also of an older version (V12-99). */
  | { type: "choose" }
  /** They go on without what could not be made (V12-99). */
  | { type: "title_card" }
  | { type: "regenerate" }
  /** They want to change a finished film: it is back at its gate (#401). */
  | { type: "reopen" }
  | { type: "reject" }
  /** The owner cancels a job that has not finished (FR-PL-10); a retry starts it again. */
  | { type: "cancel" }
  /** The owner retries a failed step. */
  | { type: "retry" }
  /** A step upstream got a new approved version (FR-PL-6). */
  | { type: "upstream_approved" }
  /** The pipeline reaches a stale step that was approved, and nothing it uses changed (FR-PL-6). */
  | { type: "unchanged" }
  /** A stale step is re-run when the pipeline reaches it again; in manual mode its new version stops at the gate. */
  | { type: "rerun" };

export type StepEventType = StepEvent["type"];

export interface Transition {
  to: StepStatus;
  /** Start a new version of the step (FR-PL-2: outputs are immutable). */
  newVersion?: true;
  /** Save the owner's edited output as a new, approved version (FR-PL-3). */
  saveEditAsVersion?: true;
  /** Re-queue the same job after the backoff delay. */
  requeue?: true;
  /** End the video with status `rejected`. */
  rejectVideo?: true;
  /** The version was approved: it may be kept once the pipeline reaches it again (FR-PL-6). */
  keepable?: true;
  /** Mark the steps that need this one stale (FR-PL-6). */
  staleDownstream?: true;
}

export class InvalidTransitionError extends Error {
  constructor(
    readonly from: StepStatus,
    readonly event: StepEventType,
  ) {
    super(`no transition from "${from}" on "${event}"`);
    this.name = "InvalidTransitionError";
  }
}

/** Whether a step in this status has a job, now or for later. */
export const needsJob = (status: StepStatus): boolean =>
  status === "pending" ||
  status === "running" ||
  status === "paused_usage_limit";

const gate = (mode: Mode): Transition =>
  mode === "auto"
    ? { to: "approved", staleDownstream: true }
    : { to: "waiting_owner" };

/** The owner's own version, approved as it is saved. */
const SAVED = {
  to: "approved",
  saveEditAsVersion: true,
  staleDownstream: true,
} as const satisfies Transition;

/** Applies `event` to a step in status `from`. Throws InvalidTransitionError when the table has no row for it. */
export function transition(from: StepStatus, event: StepEvent): Transition {
  switch (from) {
    case "pending":
      if (event.type === "queued") return { to: "running" };
      // Nothing to invalidate yet: a pending step stays pending.
      if (event.type === "upstream_approved") return { to: "pending" };
      break;
    case "running":
      if (event.type === "completed") return gate(event.mode);
      if (event.type === "failed")
        return event.retry
          ? { to: "running", requeue: true }
          : { to: "failed" };
      if (event.type === "usage_limited") return { to: "paused_usage_limit" };
      if (event.type === "cancel") return { to: "failed" };
      // Its input changed under it: the running job's result is discarded (job idempotency is per version).
      if (event.type === "upstream_approved") return { to: "stale" };
      break;
    case "paused_usage_limit":
      if (event.type === "usage_reset") return { to: "running", requeue: true };
      if (event.type === "cancel") return { to: "failed" };
      if (event.type === "upstream_approved") return { to: "stale" };
      break;
    case "waiting_owner":
      if (event.type === "approve")
        return { to: "approved", staleDownstream: true };
      if (event.type === "edit" || event.type === "choose") return SAVED;
      if (event.type === "regenerate")
        return { to: "pending", newVersion: true };
      if (event.type === "reject")
        return { to: "waiting_owner", rejectVideo: true };
      if (event.type === "upstream_approved") return { to: "stale" };
      break;
    case "failed":
      if (event.type === "choose" || event.type === "title_card") return SAVED;
      if (event.type === "retry") return { to: "pending", newVersion: true };
      // The owner discards a video whose step cannot be made.
      if (event.type === "reject") return { to: "failed", rejectVideo: true };
      if (event.type === "upstream_approved") return { to: "stale" };
      break;
    case "approved":
      if (event.type === "upstream_approved")
        return { to: "stale", keepable: true };
      if (event.type === "reopen") return { to: "waiting_owner" };
      // FR-PL-6: the owner revises an approved step; its new approved
      // version makes the steps that need it stale.
      if (event.type === "edit" || event.type === "choose") return SAVED;
      if (event.type === "regenerate")
        return { to: "pending", newVersion: true };
      break;
    case "stale":
      // Not a new version: the steps after it are compared on their own.
      if (event.type === "unchanged") return { to: "approved" };
      if (event.type === "choose") return SAVED;
      if (event.type === "rerun") return { to: "pending", newVersion: true };
      if (event.type === "upstream_approved") return { to: "stale" };
      break;
  }
  throw new InvalidTransitionError(from, event.type);
}
