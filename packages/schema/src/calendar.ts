import { z } from "zod";
import { PostOfAutopilot } from "./autopilot/one-yes.js";
import { Id, Platform } from "./common.js";
import {
  BEHIND_MS,
  Obstacle,
  PLATFORM_PROBLEMS,
  POST_PROBLEMS,
  POST_STATES,
  POST_STORY_STEPS,
  PostingPlatform,
} from "./posting.js";

// The calendar (PRD FR-CA-1 to FR-CA-3, FR-PO-3 to FR-PO-5): the videos the
// owner posts by hand, and those that wait for the Studio to post them.

/** The address of a post; what is pasted without `https://` gets it. */
const PostLink = z
  .string()
  .trim()
  .max(500)
  .transform((s) => (/^[a-z]+:/i.test(s) ? s : `https://${s}`))
  .pipe(z.url({ protocol: /^https?$/, hostname: z.regexes.domain }));

/** One video on one platform: when it is due, and where it went. */
export const CalendarPost = z.strictObject({
  videoId: Id,
  channelId: Id,
  title: z.string().min(1),
  /** The video's chosen thumbnail, a JPEG, as in `VideoSummary`. */
  thumbnailAssetId: Id.nullable(),
  platform: Platform,
  plannedAt: z.iso.datetime(),
  /** Null until the owner says it is posted. */
  postedAt: z.iso.datetime().nullable(),
  link: z.string().nullable(),
  /** `hand`: the owner posts it. See `phaseOf` for what it means now. */
  state: z.enum(POST_STATES),
  /** The owner's yes, where the channel waits for one. */
  approvedAt: z.iso.datetime().nullable(),
  /** What stops a post of the Studio now, known before its hour (FR-PO-11). */
  obstacle: Obstacle.nullable(),
  /** The access to its account ends at this time, before its hour. */
  accessEndsAt: z.iso.datetime().optional(),
  /** Why it waits for the owner, or why the Studio stopped trying. */
  problem: z.enum(POST_PROBLEMS).nullable(),
  /** The platform has it, or may have it, although it should not go out. */
  stuck: z.boolean(),
  /**
   * It may be online, and the Studio has no way to look: only the owner can
   * say. `at`: it was left there with this hour, at which it goes online by
   * itself. `link`: where the owner can remove it.
   */
  left: z
    .strictObject({
      at: z.iso.datetime().nullable(),
      link: z.string().nullable(),
    })
    .nullable(),
  /** Absent: the video was made by hand, and the settings of its channel say what it waits for. */
  autopilot: PostOfAutopilot.optional(),
});
export type CalendarPost = z.infer<typeof CalendarPost>;

/** Left at the platform, and it can still go online there by itself. */
export const stillComes = (at: string | Date | null, now: number): boolean =>
  at !== null && new Date(at).getTime() + BEHIND_MS > now;

/** `GET /api/calendar`: the posts from `from` until just before `to`. */
export const CalendarQuery = z.strictObject({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  /** This video's posts too, whenever they are. */
  videoId: Id.optional(),
});
export type CalendarQuery = z.infer<typeof CalendarQuery>;

/** Why a finished video has no date. */
export const WAITING_REASONS = [
  "no_account",
  /** No platform with an account can take it: `obstacle` says why. */
  "blocked",
  "taken_off",
  "no_hours",
  /** No free hour in the next four weeks. */
  "full",
  /** Nothing is in the way any more. */
  "free",
] as const;

export const Calendar = z.strictObject({
  /**
   * Every post of each video that has one in the range or one still to post
   * from before now, by time: so a post in the list may be out of the range.
   */
  posts: z.array(CalendarPost),
  /** Finished videos with no post planned and their files still stored, the newest first. */
  ready: z.array(
    CalendarPost.pick({
      videoId: true,
      channelId: true,
      title: true,
      thumbnailAssetId: true,
    }).extend({
      reason: z.enum(WAITING_REASONS),
      obstacle: z
        .strictObject({ platform: PostingPlatform, what: Obstacle })
        .nullable(),
      /** Where it goes when it is planned: by the Studio, and by hand. */
      platforms: z.array(Platform),
    }),
  ),
  /** The hours in the range that no video has. */
  free: z.array(z.strictObject({ channelId: Id, at: z.iso.datetime() })),
});
export type Calendar = z.infer<typeof Calendar>;

/** Plans the video on these platforms, moves it there, or (`null`) takes it off the calendar. */
export const PostPlan = z.strictObject({
  platforms: z.array(Platform).min(1),
  plannedAt: z.iso.datetime().nullable(),
});
export type PostPlan = z.infer<typeof PostPlan>;

/**
 * `POST /api/videos/:id/posts`: the next free hour of its channel, or the
 * owner's yes, their stop, and that taken back.
 */
export const PostAction = z.strictObject({
  action: z.enum([
    "next",
    "approve",
    "stop",
    "resume",
    /** Post it now, whatever its hour is. */
    "now",
    /** After a refusal: once more, from the start. */
    "retry",
    /** Look again whether it is online. */
    "look",
    /** The owner looked: it is not there, so it may be sent. */
    "not_there",
    /** The owner took it back on the platform. */
    "taken_back",
  ]),
  platforms: z.array(Platform).min(1),
});
export type PostAction = z.infer<typeof PostAction>;

/** `GET /api/videos/:id/posts/:platform`: one post, and all that happened to it. */
export const PostStory = z.strictObject({
  post: CalendarPost,
  story: z.array(
    z.strictObject({
      at: z.iso.datetime(),
      what: z.enum(POST_STORY_STEPS),
      hour: z.iso.datetime().optional(),
      problem: z.enum(PLATFORM_PROBLEMS).optional(),
      link: z.string().optional(),
    }),
  ),
  aiLabel: z.boolean(),
  /** Where the owner can change or take back what the platform has. */
  manage: z.string().nullable(),
});
export type PostStory = z.infer<typeof PostStory>;

/** What the owner says about one post. A link belongs to a post that is out. */
export const PostUpdate = z
  .strictObject({
    posted: z.boolean().optional(),
    link: PostLink.nullable().optional(),
  })
  .refine((u) => u.posted !== undefined || u.link !== undefined, {
    message: "nothing to change",
  });
export type PostUpdate = z.infer<typeof PostUpdate>;

/** By hand, still to post, and its time has come. */
export const isDue = (
  p: Pick<CalendarPost, "plannedAt" | "postedAt" | "state">,
  now: number,
): boolean =>
  p.state === "hand" && p.postedAt === null && Date.parse(p.plannedAt) <= now;
