import { AGENT_IDS, JobKind, type AgentId, type Lane } from "@media/schema";

/** What a job needs most, and so which jobs it can run beside (TRD §7, ADR-M17). */
export const LANE_OF: Record<JobKind, Lane> = {
  research: "ai",
  script: "ai",
  storyboard: "ai",
  drawing: "ai",
  preview: "ai",
  thumbnail: "ai",
  publish_pack: "ai",
  trend_scan: "ai",
  style: "ai",
  voice: "voice",
  voice_test: "voice",
  final: "render",
  pictures: "render",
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
  ahead = false,
  /** The step is on, and the worker makes thumbnails. */
  thumbnails = false,
): string[] {
  // A voice can start beside pictures, never the reverse. Only one job
  // may use the store, even if a second worker asks.
  const rendering = jobs.some(
    ({ label, active }) =>
      active && ["pictures", "final"].includes(label.split("/")[0]!),
  );
  const wait =
    !ahead ||
    jobs.some(({ label, active }) => {
      const kind = label.split("/")[0];
      return (
        kind === "final" ||
        (active && (kind === "voice" || kind === "voice_test"))
      );
    });
  return jobs
    .filter(({ label, active }) => {
      const kind = JobKind.safeParse(label.split("/")[0]).data;
      if (!kind) return false;
      const its = LANE_OF[kind];
      return (
        (lane !== undefined && its !== lane) ||
        (its === "render" && rendering) ||
        (kind === "pictures" && wait) ||
        (limited && its === "ai") ||
        (kind === "drawing" && !draws) ||
        (kind === "thumbnail" && !thumbnails) ||
        (active && ONE_PER_CHANNEL.has(kind))
      );
    })
    .map(({ label }) => label);
}

/** The agents that must all be limited before the AI lane waits: a channel may use fewer. */
export const EVERY_AGENT: readonly AgentId[] = AGENT_IDS;
