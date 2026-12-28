import { z } from "zod";
import { PostingPlatform, PostNumbers, type AccountState } from "./posting.js";

// The numbers of posts and accounts as the Studio stored them (PRD FR-ST-1,
// ADR-M22). Each platform counts in its own way: nothing here adds them up.

/** Why the numbers of a post are not read now. The ones from before stay. */
export const NUMBERS_PROBLEMS = [
  /** Posted by hand, and the owner has not said where. */
  "no_link",
  /** No account of this platform is connected. */
  "off",
  "sign_in",
  /** The platform does not let the account read them. */
  "account_refused",
  /** Another account is connected than the one it was read with. */
  "other_account",
  /** This account has no post at that link. */
  "not_found",
  /** The platform does not have it any more. */
  "gone",
  /** It has the post, and does not tell its numbers. */
  "refused",
  /** It answered something the Studio does not understand. */
  "odd_answer",
  "no_answer",
  /** Too many calls: the Studio waits. */
  "limit",
] as const;
export const NumbersProblem = z.enum(NUMBERS_PROBLEMS);
export type NumbersProblem = z.infer<typeof NumbersProblem>;

/** Every number but the curve, which is kept only as it is now. */
export const Counts = PostNumbers.omit({ watching: true });
export type Counts = z.infer<typeof Counts>;

/** A first comparison needs this many videos: with fewer, one lucky video is the usual. */
export const FIRST_COMPARISON = 10;
/** From here on differences say something, and so do the hours. */
export const ENOUGH_VIDEOS = 20;

/** A post beside the others of its account, all at the same age. */
export const Compared = z.object({
  /** The age, in days since each of them was posted. */
  days: z.number().int(),
  /** Its own views at that age. */
  views: z.number().int(),
  /** Of the video in the middle: "usual". */
  usual: z.number().int(),
  times: z.number(),
  /** How many videos are compared, with this one; and how many of them had more. */
  of: z.number().int(),
  above: z.number().int(),
});
export type Compared = z.infer<typeof Compared>;

export const middle = (values: readonly number[]): number | undefined => {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2
    ? sorted[half]
    : (sorted[half - 1]! + sorted[half]!) / 2;
};
/**
 * How a video does on all its platforms together: the platform in the middle.
 * It compares each one's "times the usual", never the views themselves.
 */
export const timesOf = (
  posts: readonly { compared: Compared | null }[],
): number | undefined =>
  middle(posts.flatMap((p) => (p.compared ? [p.compared.times] : [])));

/** `readAt` null: nothing is known yet. */
const Read = z.object({
  platform: PostingPlatform,
  postedAt: z.iso.datetime(),
  readAt: z.iso.datetime().nullable(),
  /**
   * The numbers that are older than `readAt`, and from when: the platform gave
   * them once, and not the last time.
   */
  older: z.partialRecord(PostNumbers.keyof(), z.iso.datetime()),
  problem: NumbersProblem.nullable(),
  /** Null: too early, too few videos, or not read at an age the others were. */
  compared: Compared.nullable(),
});

/** `GET /api/videos/:id/numbers`: each platform by itself. */
export const VideoNumbers = z.array(
  Read.extend({
    numbers: PostNumbers.nullable(),
    /** The last reading of each day that has one, oldest first; `null` as in `PostNumbers`. */
    days: z.array(Counts.extend({ at: z.iso.datetime() })),
    /** How many videos of this account have views from their first days. */
    measured: z.number().int(),
    /** The share that still watches after 3 seconds, of the video in the middle; null: too few videos. */
    usualAfter3s: z.number().nullable(),
  }),
);
export type VideoNumbers = z.infer<typeof VideoNumbers>;

/** `GET /api/channels/:id/numbers`. */
export const ChannelNumbers = z.object({
  accounts: z.array(
    z.object({
      platform: PostingPlatform,
      state: z.enum([
        "connected",
        "sign_in",
        "refused",
      ] satisfies AccountState[]),
      /** Of the account that is connected now, for the last 29 days, oldest first. */
      followers: z.array(
        z.object({
          at: z.iso.datetime(),
          followers: z.number().int().nullable(),
        }),
      ),
    }),
  ),
  /** The clock of the channel: `days` and `hours` are on it. */
  timeZone: z.string(),
  /** The last 28 whole days, oldest first. */
  days: z.array(z.iso.date()),
  /**
   * New views on each of `days`, worked out between two readings. Null: before
   * the first post, or not read to its end yet.
   */
  views: z.partialRecord(PostingPlatform, z.array(z.number().int().nullable())),
  /** How many videos have views from their first days, on the platform with the most. */
  measured: z.number().int(),
  /** The posting hours, as the videos did that went out then; the best first. */
  hours: z.array(
    z.object({
      /** 1 is Monday, 7 is Sunday. */
      day: z.number().int(),
      time: z.string(),
      videos: z.number().int(),
      /** Null: too few videos. */
      times: z.number().nullable(),
      /** Only where most of its videos say the same. */
      stands: z.enum(["better", "worse"]).nullable(),
    }),
  ),
  /** Newest first. */
  posts: z.array(
    Read.extend({
      videoId: z.uuid(),
      title: z.string(),
      plannedAt: z.iso.datetime(),
      numbers: Counts.nullable(),
    }),
  ),
});
export type ChannelNumbers = z.infer<typeof ChannelNumbers>;
