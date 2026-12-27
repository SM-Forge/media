import { STEP_KINDS, type JobKind } from "@media/schema";

/** The owner is listening for a test take: it goes before everything. */
const VOICE_TEST = 100;
/** Short jobs that belong to no video go before the videos' steps. */
const SHORT = 50;
/** The first step; each later one adds 1. */
const FIRST_STEP = 10;

/**
 * Which waiting job goes first (TRD §7): the higher number, then the older
 * job. A later step goes before an earlier one, so a video is finished before
 * the next one starts.
 */
export function jobPriority(kind: JobKind): number {
  if (kind === "pictures") return 0;
  if (kind === "voice_test") return VOICE_TEST;
  if (kind === "style" || kind === "trend_scan") return SHORT;
  // It finishes a storyboard: before a new one, after what is further on. In
  // whole numbers that is the rank of the voice, which has its own lane.
  if (kind === "drawing") return jobPriority("voice");
  // Made beside the preview, which goes first: the film waits for that one.
  if (kind === "thumbnail") return jobPriority("voice");
  return FIRST_STEP + STEP_KINDS.indexOf(kind);
}
