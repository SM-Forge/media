import { z } from "zod";
import { Id, Platform } from "./common.js";

// The calendar of the videos the owner posts by hand (PRD FR-CA-1 to
// FR-CA-3). The Studio plans, reminds and keeps track; it never posts.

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
});
export type CalendarPost = z.infer<typeof CalendarPost>;

/** `GET /api/calendar`: the posts from `from` until just before `to`. */
export const CalendarQuery = z.strictObject({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  /** This video's posts too, whenever they are. */
  videoId: Id.optional(),
});
export type CalendarQuery = z.infer<typeof CalendarQuery>;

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
    }),
  ),
});
export type Calendar = z.infer<typeof Calendar>;

/** Plans the video on these platforms, moves it there, or (`null`) takes it off the calendar. */
export const PostPlan = z.strictObject({
  platforms: z.array(Platform).min(1),
  plannedAt: z.iso.datetime().nullable(),
});
export type PostPlan = z.infer<typeof PostPlan>;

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

/** Still to post, and its time has come. */
export const isDue = (
  p: Pick<CalendarPost, "plannedAt" | "postedAt">,
  now: number,
): boolean => p.postedAt === null && Date.parse(p.plannedAt) <= now;
