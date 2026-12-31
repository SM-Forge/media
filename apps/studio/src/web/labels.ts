import {
  CAUSE_LABELS,
  type AgentId,
  type FailCause,
  type Step,
  type StepFailure,
  type StepKind,
  type TopicSource,
  type VideoDetail,
} from "@media/schema";
import type { IconName } from "./icons.js";

// The words every page uses for the same thing.

/**
 * What a step is to the owner. Rejecting a video ends the video, and the row of
 * the step that waited stays as it was: it waits for nobody any more (L17). So
 * whatever shows or asks a step's status takes it from `stepState`.
 */
export type StepState = Step["status"] | "rejected";
export const stepState = (
  video: Pick<VideoDetail, "status">,
  step: Pick<Step, "status">,
): StepState =>
  video.status === "rejected" && step.status === "waiting_owner"
    ? "rejected"
    : step.status;

export const STEP_STATE_LABELS: Record<StepState, string> = {
  pending: "Pending",
  running: "Running",
  waiting_owner: "Waiting for you",
  approved: "Approved",
  failed: "Failed",
  paused_usage_limit: "Paused (usage limit)",
  stale: "Stale",
  rejected: "Rejected",
};

export const FAILURE_LABELS: Record<StepFailure["reason"], string> = {
  usage_limit: "every agent reached its usage limit",
  invalid_output: "the output did not meet the rules",
  timeout: "it took too long",
  error: "an error",
  cancelled: "you stopped it",
};
/** Why it failed, for the end of a sentence. */
export const whyFailed = (
  reason: StepFailure["reason"],
  cause: FailCause | undefined,
) => (cause ? CAUSE_LABELS[cause] : FAILURE_LABELS[reason]);

export const AGENT_LABELS: Record<AgentId, string> = {
  "claude-cli": "Claude",
  "codex-cli": "Codex",
};

export const SOURCE_LABELS: Record<TopicSource["type"], string> = {
  hacker_news: "Hacker News",
  github_trending: "GitHub",
  product_hunt: "Product Hunt",
  youtube_search: "YouTube",
  rss: "Feed",
};
export function sourceName(source: TopicSource): string {
  if (source.type === "youtube_search") return `YouTube "${source.query}"`;
  if (source.type === "rss") return new URL(source.url).hostname;
  return SOURCE_LABELS[source.type];
}

export const STEP_ICONS: Record<StepKind, IconName> = {
  topic: "hash",
  research: "book",
  script: "type",
  storyboard: "layout",
  voice: "mic",
  preview: "eye",
  thumbnail: "frame",
  final: "clapper",
  publish_pack: "package",
};
