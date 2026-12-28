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
});

/** `GET /api/videos/:id/numbers`: each platform by itself. */
export const VideoNumbers = z.array(
  Read.extend({
    numbers: PostNumbers.nullable(),
    /** The last reading of each day that has one, oldest first; `null` as in `PostNumbers`. */
    days: z.array(Counts.extend({ at: z.iso.datetime() })),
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
