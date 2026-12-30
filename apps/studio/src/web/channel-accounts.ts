import {
  PLATFORM_LABELS,
  type Platform,
  type PublishPackOutput,
  type VideoDetail,
} from "@media/schema";
import { useQuery } from "@tanstack/react-query";
import { useApi } from "./api.js";

export function useChannelAccounts(channelId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: ["accounts", channelId],
    queryFn: () => api.accounts(channelId),
    refetchInterval: 60_000,
    enabled,
  }).data;
}

/** Where a finished video is planned or posted. */
export function useVideoPosts(video: VideoDetail) {
  const api = useApi();
  return useQuery({
    queryKey: ["calendar", "of", video.id],
    queryFn: () => {
      const now = new Date().toISOString();
      return api.calendar({ from: now, to: now, videoId: video.id });
    },
    enabled: video.status === "done",
  }).data?.posts.filter((p) => p.videoId === video.id);
}

/**
 * Who posts a video where (FR-PO-1, FR-PO-3): the Studio where an account is
 * connected, but for a post that was the owner's before. Undefined until known.
 */
export function useWhoPosts(
  video: VideoDetail,
  pack: PublishPackOutput | undefined,
) {
  const accounts = useChannelAccounts(video.channelId);
  const posts = useVideoPosts(video);
  if (!pack || !accounts || (video.status === "done" && !posts))
    return undefined;
  const studio: Platform[] = [];
  const hand: Platform[] = [];
  for (const p of accounts.platforms) {
    if (!pack.posts[p]) continue;
    const its =
      accounts.available &&
      accounts.accounts.some((a) => a.platform === p) &&
      posts?.find((x) => x.platform === p)?.state !== "hand";
    (its ? studio : hand).push(p);
  }
  return { studio, hand };
}

const AND = new Intl.ListFormat("en-GB");
const on = (platforms: readonly Platform[]) =>
  AND.format(platforms.map((p) => PLATFORM_LABELS[p]));

/** In half a sentence; the page goes on from there. */
export const whoPosts = ({
  studio,
  hand,
}: NonNullable<ReturnType<typeof useWhoPosts>>): string =>
  studio.length === 0
    ? "You post it yourself"
    : hand.length === 0
      ? "The Studio posts it"
      : `The Studio posts it on ${on(studio)}, and you post it on ${on(hand)}`;

/** An account of TikTok is lost at Buffer, not at TikTok (ADR-M33). */
export const TIKTOK_LOST = {
  sign_in: "Buffer refused the key for TikTok",
  refused: "Buffer cannot reach the TikTok account",
} as const;
