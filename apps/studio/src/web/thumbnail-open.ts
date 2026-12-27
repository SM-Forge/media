import {
  isStepOn,
  PLATFORM_LABELS,
  type Platform,
  type VideoDetail,
} from "@media/schema";
import { useQuery } from "@tanstack/react-query";
import { useApi } from "./api.js";

const MINUTE_MS = 60_000;

/**
 * Whether the owner can still change the thumbnail: while the video is made, and
 * once it is done until it is posted somewhere. The calendar knows its posts.
 * When that cannot be read it stays open: the Studio refuses what is too late.
 */
export function useThumbnailOpen(
  video: VideoDetail,
  sample: boolean,
): { open: boolean; posted: Platform[] } {
  const api = useApi();
  const done = video.status === "done" && !sample && isStepOn("thumbnail");
  const { data, isPending } = useQuery({
    // Under "calendar", so ticking a post there asks again.
    queryKey: ["calendar", "of", video.id],
    queryFn: () => {
      const now = Date.now();
      return api.calendar({
        from: new Date(now).toISOString(),
        to: new Date(now + MINUTE_MS).toISOString(),
        videoId: video.id,
      });
    },
    enabled: done,
  });
  if (!done)
    return { open: video.status === "in_progress" && !sample, posted: [] };
  const posted = (data?.posts ?? [])
    .filter((p) => p.videoId === video.id && p.postedAt !== null)
    .map((p) => p.platform);
  return { open: !isPending && posted.length === 0, posted };
}

/** Why a posted video keeps its thumbnail. */
export const postedNote = (posted: readonly Platform[]): string =>
  `Posted on ${posted.map((p) => PLATFORM_LABELS[p]).join(", ")}, so its thumbnail cannot change any more.`;
