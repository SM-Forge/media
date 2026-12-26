import type { Storyboard } from "@media/schema";
import { storyboardFrames } from "./storyboard-video.js";

/** The composition the final render selects (TRD §7 `final`). */
export const STORYBOARD_COMPOSITION_ID = "Storyboard";

/** The final and the Remotion root both know the full timing from the take. */
export function storyboardMetadata(storyboard: Storyboard) {
  const { fps, width, height } = storyboard;
  return { durationInFrames: storyboardFrames(storyboard), fps, width, height };
}
