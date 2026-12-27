import { z } from "zod";
import { Platform } from "./common.js";
import { POST_LIMITS, type PostText } from "./publish.js";

// Posting by the Studio itself (PRD FR-PO-*, ADR-M20): what each platform can
// do, the settings of a channel, and the state and the story of one post.

/** The platforms the Studio can post to. TikTok stays by hand. */
export const PostingPlatform = Platform.exclude(["tiktok"]);
export type PostingPlatform = z.infer<typeof PostingPlatform>;

export interface PlatformCan {
  /**
   * It takes the video before its hour and publishes it itself. Only where the
   * Studio can still move it and take it back: a Stop must always work.
   */
  early: boolean;
  /** `link`: it fetches the film itself. `upload`: the worker sends the bytes (TC-6). */
  film: "link" | "upload";
  /** It takes a picture of ours as the cover. */
  cover: boolean;
  maxSeconds: number;
  /** In any 24 hours, for one account. */
  postsPerDay: number;
  /** The texts it wants and how long each may be; null: no limit is documented. */
  texts: Readonly<Record<string, number | null>>;
  maxHashtags: number | null;
  /** Characters it refuses in a text. */
  refuses: string;
}

/**
 * From the official documents, 2026-12-27 (#365), except the longest films of
 * Instagram and YouTube: #373 checks those. #374 tests all on real accounts.
 * Facebook's 90 seconds: "Reels Publishing API", developers.facebook.com
 * /docs/video-api/guides/reels-publishing. The texts: see `POST_LIMITS`.
 */
export const PLATFORM_CAN: Record<PostingPlatform, PlatformCan> = {
  instagram: {
    early: false,
    film: "link",
    cover: true,
    maxSeconds: 15 * 60,
    postsPerDay: 50,
    texts: POST_LIMITS.instagram,
    maxHashtags: 30,
    refuses: "",
  },
  facebook: {
    early: false,
    film: "link",
    cover: true,
    maxSeconds: 90,
    postsPerDay: 30,
    texts: POST_LIMITS.facebook,
    maxHashtags: null,
    refuses: "",
  },
  youtube_shorts: {
    early: true,
    film: "upload",
    // It wants the picture's bytes too, once the video is there: see ADR-M20.
    cover: false,
    maxSeconds: 3 * 60,
    postsPerDay: 100,
    texts: POST_LIMITS.youtube_shorts,
    maxHashtags: null,
    refuses: "<>",
  },
};

/**
 * Why a platform did not do what was asked. A fixed list and never its own
 * words: those could carry a token or a link to a film (NFR-5).
 */
export const PLATFORM_PROBLEMS = [
  /** No answer came, so nobody knows whether it was done: look first. */
  "no_answer",
  /** The access is not good any more. */
  "sign_in",
  /** The account itself may not post; the owner solves that on the platform. */
  "account_refused",
  /** Too many posts or calls; it passes. */
  "limit",
  "film_refused",
  "text_refused",
  "refused",
] as const;
export type PlatformProblem = (typeof PLATFORM_PROBLEMS)[number];

/**
 * Where a post is. A post that is out has `posted_at`, whatever its state: that
 * stays the only place that says so. Waiting for a yes, late and on hold are
 * not states either: they follow from the hour and the settings.
 */
export const POST_STATES = [
  /** The owner posts it: every post from before V13, and TikTok. */
  "hand",
  /** The Studio sends it at its hour. */
  "planned",
  /** The platform has it and publishes it at its hour. */
  "handed",
  /** It is being sent. Found after a restart: look before anything else. */
  "sending",
  /** Too late, or nobody can tell whether it is online: the owner decides. */
  "ask",
  /** The Studio has stopped trying. */
  "failed",
  /** The owner stopped it. */
  "stopped",
] as const;
export type PostState = (typeof POST_STATES)[number];

export const POST_STORY_STEPS = [
  "planned",
  "moved",
  "approved",
  "stopped",
  "resumed",
  /** The Studio looked, and it was not online. */
  "not_online",
  "sent",
  "handed",
  "taken_back",
  "online",
  /** Its hour passed while the Studio was away. */
  "missed",
  "asked",
  "refused",
  "gave_up",
  /** The owner posted it. */
  "posted_by_hand",
  /** It became one the owner posts, as its account is gone. */
  "left_to_owner",
] as const;

/** One line of the story of a post. No free text (NFR-5). */
export interface PostStoryLine {
  at: string;
  what: (typeof POST_STORY_STEPS)[number];
  /** The hour it was planned for or moved to. */
  hour?: string;
  problem?: PlatformProblem;
}

/**
 * What stops a video on one platform, known before its hour (FR-PO-11). The
 * other platforms go on without it.
 */
export type Obstacle =
  | { type: "account"; state: "off" | "sign_in" | "refused" }
  /** Nothing helps but another film: the platform is left out. */
  | { type: "film"; seconds: number; max: number }
  | { type: "no_text" }
  | { type: "too_long"; field: string; over: number }
  | { type: "refused_characters"; field: string };

/**
 * Everything that stops this platform now, in the order to solve it.
 * `account`: undefined when accounts cannot be connected at all, so that the
 * owner posts by hand and misses none.
 */
export function obstacles(
  platform: PostingPlatform,
  {
    account,
    durationMs,
    texts,
  }: {
    account: AccountState | "ending" | "off" | undefined;
    /** Null: not known yet. */
    durationMs: number | null;
    /** All the texts of the pack, or only those of this platform. */
    texts: readonly Pick<PostText, "platform" | "field" | "limit" | "file">[];
  },
): Obstacle[] {
  const found: Obstacle[] = [];
  if (account === "off" || account === "sign_in" || account === "refused")
    found.push({ type: "account", state: account });
  const { maxSeconds: max, refuses } = PLATFORM_CAN[platform];
  if (durationMs !== null && durationMs > max * 1000)
    found.push({ type: "film", seconds: durationMs / 1000, max });
  const own = texts.filter((t) => t.platform === platform);
  if (own.length === 0) found.push({ type: "no_text" });
  for (const { field, limit, file } of own) {
    if (limit !== null && file.text.length > limit)
      found.push({ type: "too_long", field, over: file.text.length - limit });
    if ([...refuses].some((c) => file.text.includes(c)))
      found.push({ type: "refused_characters", field });
  }
  return found;
}

/** An account the owner connected; without one there is no row. */
export type AccountState =
  /** In use. That its access ends soon is read from `ends_at`. */
  "connected" | "sign_in" | "refused";

const timeZone = (name: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: name });
    return true;
  } catch {
    return false;
  }
};

/** The hours at which a channel posts, on the clock of its time zone. */
export const PostingHour = z.strictObject({
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM"),
  /** 1 is Monday, 7 is Sunday. */
  days: z
    .array(z.number().int().min(1).max(7))
    .min(1)
    .refine((d) => new Set(d).size === d.length, "a day is there twice"),
});
export type PostingHour = z.infer<typeof PostingHour>;

/** How a channel posts. `paused` works at once, on its own. */
export const PostingSettings = z.strictObject({
  hours: z.array(PostingHour),
  /** An IANA name, so that an hour stays right when the clocks change. */
  timeZone: z.string().refine(timeZone, "unknown time zone"),
  /** Wait for the owner's yes, post unless they stop it, or just post. */
  before: z.enum(["yes", "stop", "nothing"]),
  /** With `stop`: how long before its hour the owner is told. */
  noticeHours: z.number().int().min(1).max(24),
  /** How late a post still goes out without asking. */
  lateHours: z.number().int().min(0).max(24),
  /** Tells the platform that the video is made with AI. */
  aiLabel: z.boolean(),
  paused: z.boolean(),
});
export type PostingSettings = z.infer<typeof PostingSettings>;

/** A channel without settings of its own. */
export const DEFAULT_POSTING: PostingSettings = {
  hours: [],
  timeZone: "UTC",
  before: "yes",
  noticeHours: 4,
  lateHours: 3,
  aiLabel: true,
  paused: false,
};

const Count = z.number().int().min(0).nullable();

/** What a platform tells about one post. Null: it does not give that number; never zero. */
export const PostNumbers = z.strictObject({
  views: Count,
  likes: Count,
  comments: Count,
  shares: Count,
  saves: Count,
  averageWatchMs: Count,
  /** The share of viewers who still watch after 3 seconds, 0 to 1. */
  after3s: z.number().min(0).max(1).nullable(),
  /** Who still watches, at even steps over the film; above 1 where parts are watched again. */
  watching: z.array(z.number().min(0)).nullable(),
  /** False: the platform may still correct them. */
  final: z.boolean(),
});
export type PostNumbers = z.infer<typeof PostNumbers>;

/** Public projection only. Neither sign-in answers nor platform URLs belong here. */
export const ChannelAccounts = z.object({
  available: z.boolean(),
  /** The channel's setting: its posts say that they are made with AI (FR-PO-9). */
  aiLabel: z.boolean(),
  accounts: z.array(
    z.object({
      platform: PostingPlatform,
      name: z.string(),
      state: z.enum(["connected", "ending", "sign_in", "refused"]),
      endsAt: z.iso.datetime().nullable(),
      checkedAt: z.iso.datetime(),
      connectedAt: z.iso.datetime(),
      pictureAssetId: z.uuid().nullable(),
      planned: z.number(),
    }),
  ),
});
export type ChannelAccounts = z.infer<typeof ChannelAccounts>;

export const AccountAction = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("connect"),
    platform: PostingPlatform,
    choice: z.union([z.literal(0), z.literal(1)]),
    instagramOnly: z.boolean(),
    pictures: z.partialRecord(PostingPlatform, z.uuid()),
  }),
  z.strictObject({ action: z.literal("check"), platform: PostingPlatform }),
  z.strictObject({
    action: z.literal("disconnect"),
    platform: PostingPlatform,
    keep: z.boolean(),
    planned: z.int().nonnegative(),
  }),
  z.strictObject({
    action: z.literal("picture"),
    assetId: z.uuid().nullable(),
  }),
  z.strictObject({ action: z.literal("ai_label"), on: z.boolean() }),
]);
export type AccountAction = z.infer<typeof AccountAction>;

export const SignInRequest = z.strictObject({
  platform: PostingPlatform,
  instagramOnly: z.boolean(),
});
export const SignInOptions = z.array(
  z.object({
    name: z.string(),
    profiles: z.array(
      z.object({
        platform: PostingPlatform,
        name: z.string(),
        picture: z.boolean(),
      }),
    ),
    missing: z.partialRecord(
      PostingPlatform,
      z.enum(["not_linked", "not_allowed"]),
    ),
  }),
);
export type SignInOptions = z.infer<typeof SignInOptions>;
