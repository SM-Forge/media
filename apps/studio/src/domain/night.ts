import type { NightState, StepKind, StepStatus } from "@media/schema";

// What was made in the last night (FR-PL-12). Pure, and in instants only: the
// Studio does not know the owner's time zone, so no midnight, evening or
// morning appears here.

/** The hours of one night are less than this apart, and those of two nights more. */
export const NIGHT_MS = 12 * 60 * 60 * 1000;

export interface SetHour {
  startAt: Date;
  startedAt: Date | null;
}

/**
 * The videos of the last night, by their hour: the last hour that came, and
 * those less than `NIGHT_MS` before it. A Studio that was off starts a video
 * late; it still belongs to the night of its hour. One the owner started
 * before its hour was not made then.
 */
export function lastNight<T extends SetHour>(
  videos: readonly T[],
  now: Date,
): T[] {
  const came = videos
    .filter(
      (v) => v.startAt <= now && (!v.startedAt || v.startedAt >= v.startAt),
    )
    .sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  const last = came.at(-1)?.startAt.getTime() ?? 0;
  return came.filter((v) => last - v.startAt.getTime() < NIGHT_MS);
}

/** Where a video of the night is; `step` is the one it is at. */
export function nightState(video: {
  startedAt: string | null;
  step: { status: StepStatus } | null;
  steps: readonly { kind: StepKind; status: StepStatus }[];
}): NightState {
  const final = video.steps.find((s) => s.kind === "final")?.status;
  if (final === "waiting_owner" || final === "approved") return "finished";
  const at = video.step?.status;
  if (at === "failed") return "failed";
  if (!video.startedAt || at === "waiting_owner" || at === "paused_usage_limit")
    return "waiting";
  return "making";
}
