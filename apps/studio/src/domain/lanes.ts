import { AGENT_IDS, JobKind, type AgentId, type Lane } from "@media/schema";

/** What a job needs most, and so which jobs it can run beside (TRD §7, ADR-M17). */
export const LANE_OF: Record<JobKind, Lane> = {
  research: "ai",
  script: "ai",
  storyboard: "ai",
  drawing: "ai",
  preview: "ai",
  publish_pack: "ai",
  trend_scan: "ai",
  style: "ai",
  voice: "voice",
  voice_test: "voice",
  final: "render",
};

/**
 * Made one at a time in a channel: each reads what the channel's last videos
 * used when it starts (`inputAtStart`), so two at once would look alike. A
 * drawing reads none of that: its storyboard's plan is saved (V12-62).
 */
const ONE_PER_CHANNEL: ReadonlySet<JobKind> = new Set([
  "script",
  "storyboard",
  "preview",
]);

/** The jobs with one label: a kind, and for a step `/` and its channel. */
export interface LabelledJobs {
  label: string;
  /** A worker has one of them. */
  active: boolean;
}

/** The labels whose jobs may not start now. One that names no kind is let through: its job is outdated. */
export function barred(
  jobs: readonly LabelledJobs[],
  /** The lane that asks; a worker that names none takes any job. */
  lane: Lane | undefined,
  /** Every agent is at its usage limit. */
  limited: boolean,
  /** The worker takes drawings; an older one would refuse the job. */
  draws: boolean,
): string[] {
  return jobs
    .filter(({ label, active }) => {
      const kind = JobKind.safeParse(label.split("/")[0]).data;
      if (!kind) return false;
      const its = LANE_OF[kind];
      return (
        (lane !== undefined && its !== lane) ||
        (limited && its === "ai") ||
        (kind === "drawing" && !draws) ||
        (active && ONE_PER_CHANNEL.has(kind))
      );
    })
    .map(({ label }) => label);
}

/** The agents that must all be limited before the AI lane waits: a channel may use fewer. */
export const EVERY_AGENT: readonly AgentId[] = AGENT_IDS;
