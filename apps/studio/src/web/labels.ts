import type { AgentId, Step, StepKind, TopicSource } from "@media/schema";
import type { IconName } from "./icons.js";

// The words every page uses for the same thing.

export const STEP_STATUS_LABELS: Record<Step["status"], string> = {
  pending: "Pending",
  running: "Running",
  waiting_owner: "Waiting for you",
  approved: "Approved",
  failed: "Failed",
  paused_usage_limit: "Paused (usage limit)",
  stale: "Stale",
};

export const FAILURE_LABELS: Record<
  NonNullable<Step["failure"]>["reason"],
  string
> = {
  usage_limit: "every agent reached its usage limit",
  invalid_output: "the output did not meet the rules",
  timeout: "it took too long",
  error: "an error",
  cancelled: "you stopped it",
};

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
  final: "clapper",
  publish_pack: "package",
};
