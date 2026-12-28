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
  "thumbnail",
]);

/**
 * What a label ends with when a job is not like the others of its kind (V12-99).
 * `redraw`: a thumbnail with other words, which no agent makes and which reads
 * no other video. `cover`: a pack that takes its cover from the thumbnail.
 * `kept`: a pack with a new cover and its old texts, so no agent makes it either.
 */
export type LabelMark = "redraw" | "cover" | "kept";

/** The jobs with one label: a kind, and for a step `/` and its channel, maybe with a mark. */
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
  /** The worker takes a pack's cover; an older one would refuse the job. */
  covers = false,
  /** The worker says whether a film is broken; one nobody measured is not made (V14-7). */
  measures = false,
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
      const [first, , mark] = label.split("/");
      const kind = JobKind.safeParse(first).data;
      if (!kind) return false;
      const redraw = mark === "redraw";
      const its = LANE_OF[kind];
      return (
        (lane !== undefined && its !== lane) ||
        (its === "render" && rendering) ||
        (kind === "pictures" && wait) ||
        (limited && its === "ai" && !redraw && mark !== "kept") ||
        (kind === "final" && !measures) ||
        (kind === "drawing" && !draws) ||
        (kind === "thumbnail" && !thumbnails) ||
        ((mark === "cover" || mark === "kept") && !covers) ||
        (active && !redraw && ONE_PER_CHANNEL.has(kind))
      );
    })
    .map(({ label }) => label);
}

/** The agents that must all be limited before the AI lane waits: a channel may use fewer. */
export const EVERY_AGENT: readonly AgentId[] = AGENT_IDS;
