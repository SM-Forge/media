import { z } from "zod";
import { Platform } from "./common.js";
import { POST_LIMITS, type PostText } from "./publish.js";

// Posting by the Studio itself (PRD FR-PO-*, ADR-M20): what each platform can
// do, the settings of a channel, and the state and the story of one post.

/** Posting order, including the platforms the owner posts to by hand. */
export const PostingPlatform = Platform.extract([
  "instagram",
  "facebook",
  "youtube_shorts",
  "tiktok",
]);
export type PostingPlatform = z.infer<typeof PostingPlatform>;

export interface PlatformCan {
  /**
   * It takes the video before its hour and publishes it itself. Only where the
   * Studio can still move it and take it back: a Stop must always work.
   */
  early: boolean;
  /** `link`: it fetches the film itself. `upload`: the worker sends the bytes (TC-6). */
  film: "link" | "upload";
  /**
   * How it takes our cover: a link, or the bytes once it has the video (the
   * worker sends them). Null: not in a way the Studio has, so it chooses one.
   */
  cover: "link" | "upload" | null;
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
 * From the official documents, read on 2026-12-28; the pages are in ADR-M23.
 * #374 tests all on real accounts. The texts: see `POST_LIMITS`.
 * Facebook takes a cover only as bytes together with the access of the Page
 * ("Video Thumbnails"): the Studio sends no bytes and the worker has no access.
 * Instagram's pages say 100 and 50 posts a day: the smaller one is kept.
 */
export const PLATFORM_CAN: Record<PostingPlatform, PlatformCan> = {
  instagram: {
    early: false,
    film: "link",
    cover: "link",
    maxSeconds: 15 * 60,
    postsPerDay: 50,
    texts: POST_LIMITS.instagram,
    maxHashtags: 30,
    refuses: "",
  },
  facebook: {
    early: false,
    film: "link",
    cover: null,
    maxSeconds: 90,
    postsPerDay: 30,
    texts: POST_LIMITS.facebook,
    maxHashtags: null,
    refuses: "",
  },
  // ADR-M33: keep the lower daily limit.
  tiktok: {
    early: false,
    film: "link",
    cover: null,
    maxSeconds: 10 * 60,
    postsPerDay: 15,
    texts: POST_LIMITS.tiktok,
    maxHashtags: null,
    refuses: "",
  },
  youtube_shorts: {
    early: true,
    film: "upload",
    cover: "upload",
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
  /** The owner posts it: every post from before V13, and those planned without an account. */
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
  /** Its platform was taken off the channel's list (FR-PO-12). */
  "off_list",
  "resumed",
  /** The Studio looked, and it was not online. */
  "not_online",
  "sent",
  /** The worker could not deliver the film, several times. It goes on. */
  "not_arrived",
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
  /** A call got no answer: the Studio looks before anything else. */
  "no_answer",
  /** The platform has the new hour or the new text. */
  "changed",
  /** It could not be stopped or changed there; the owner was told. */
  "stuck",
  /** The owner says that it is not there. */
  "not_there",
  "cover_sent",
  /** It goes out with a picture the platform chose. */
  "cover_failed",
  /** Its account was disconnected with the video still there; `hour`: when it goes online there. */
  "left_there",
  /** Buffer kept a draft of it. Nobody sees it, and it cannot go out by itself. */
  "draft_left",
] as const;

/** Why a post waits for the owner, or why the Studio stopped trying. */
export const POST_PROBLEMS = [
  ...PLATFORM_PROBLEMS,
  /** Its hour passed, by more than the channel's limit. */
  "late",
  /** Nobody can tell whether it is online. */
  "unsure",
  /** The film is not stored any more. */
  "no_film",
  /** The film is broken (V14-7): it goes out in no mode. */
  "broken_film",
] as const;
export type PostProblem = (typeof POST_PROBLEMS)[number];

/** One line of the story of a post. No free text (NFR-5). */
export interface PostStoryLine {
  at: string;
  what: (typeof POST_STORY_STEPS)[number];
  /** The hour it was planned for or moved to. */
  hour?: string;
  problem?: PlatformProblem;
  /** `left_there`: where the owner can remove it. */
  link?: string;
}

/**
 * What stops a video on one platform, known before its hour (FR-PO-11). The
 * other platforms go on without it.
 */
export const Obstacle = z.discriminatedUnion("type", [
  /** The channel does not post there (FR-PO-12): the owner took it off its list, or never put it there. */
  z.strictObject({ type: z.literal("off_list") }),
  z.strictObject({
    type: z.literal("account"),
    state: z.enum(["off", "sign_in", "refused"]),
  }),
  /** Nothing helps but another film: the platform is left out. */
  z.strictObject({
    type: z.literal("film"),
    seconds: z.number(),
    max: z.number(),
  }),
  /** Its film is broken: nothing helps but to make the final again (V14-7). */
  z.strictObject({ type: z.literal("broken_film") }),
  z.strictObject({ type: z.literal("no_text") }),
  z.strictObject({
    type: z.literal("too_long"),
    field: z.string(),
    over: z.number(),
  }),
  z.strictObject({ type: z.literal("refused_characters"), field: z.string() }),
]);
export type Obstacle = z.infer<typeof Obstacle>;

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
    broken = false,
    texts,
  }: {
    account: AccountState | "ending" | "off" | undefined;
    /** Null: not known yet. */
    durationMs: number | null;
    broken?: boolean | undefined;
    /** All the texts of the pack, or only those of this platform. */
    texts: readonly Pick<PostText, "platform" | "field" | "limit" | "file">[];
  },
): Obstacle[] {
  const found: Obstacle[] = [];
  if (account === "off" || account === "sign_in" || account === "refused")
    found.push({ type: "account", state: account });
  if (broken) found.push({ type: "broken_film" });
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

/** How long before its end an access is said to end: a new sign-in is the owner's. */
export const ACCESS_WARN_MS = 2 * 24 * 60 * 60_000;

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

/** A free hour this near is not taken: the owner could not say no in time. */
export const LEAD_MS = 20 * 60_000;
/** How long a platform may be behind its own hour: only after this does "not online" mean that it does not come. */
export const BEHIND_MS = 10 * 60_000;
/** How far ahead a finished video looks for a free hour. */
export const PLAN_DAYS = 28;

const HOUR_MS = 60 * 60_000;
/** Nothing goes out to the second: with a limit of no hours, this is still on time. */
const ON_TIME_MS = 10 * 60_000;

/** Until when a post goes out without asking the owner again. */
export const lateAfter = (plannedAt: number, lateHours: number): number =>
  plannedAt + Math.max(lateHours * HOUR_MS, ON_TIME_MS);

/** `PUT /api/channels/:id/posting`: the settings together, or the pause alone, which needs no saving. */
export const PostingHours = PostingSettings.pick({
  timeZone: true,
  before: true,
  noticeHours: true,
  lateHours: true,
}).extend({ hours: z.array(PostingHour).max(24) });
export type PostingHours = z.infer<typeof PostingHours>;
export const PostingChange = z.union([
  PostingHours,
  z.strictObject({ paused: z.boolean() }),
]);
export type PostingChange = z.infer<typeof PostingChange>;

/** How a channel posts, and what that means now. */
export const ChannelPosting = PostingSettings.omit({ aiLabel: true }).extend({
  channelId: z.uuid(),
  /** The platforms with an account, whatever its state. */
  accounts: z.array(PostingPlatform),
  /** Its next free hours, three at most. */
  next: z.array(z.iso.datetime()),
  /** The videos the Studio has planned here. */
  planned: z.number(),
});
export type ChannelPosting = z.infer<typeof ChannelPosting>;

/** `GET /api/posting`, and the answer to every change of it. */
export const PostingOverview = z.object({
  /** The one Stop for everything. */
  stopped: z.boolean(),
  channels: z.array(ChannelPosting),
  /** What should not go out, and a platform has not given back yet. */
  stuck: z.array(
    z.object({
      videoId: z.uuid(),
      title: z.string(),
      platform: PostingPlatform,
      /** Where the owner can take it back. */
      link: z.string().nullable(),
    }),
  ),
  /** The platforms that do not answer, and since when. */
  silent: z
    .object({
      since: z.iso.datetime(),
      platforms: z.array(PostingPlatform),
    })
    .nullable(),
  /** The Studio was asleep or off, and an hour passed meanwhile. */
  away: z.object({ from: z.iso.datetime(), to: z.iso.datetime() }).nullable(),
});
export type PostingOverview = z.infer<typeof PostingOverview>;

/**
 * What a post is now: its state, its hour and the settings together, for the
 * pages, the messages and whatever sends. What holds it comes first.
 */
export type PostPhase =
  | "posted"
  /** By hand: its hour is to come, or has come. */
  | "hand"
  | "due"
  | "failed"
  | "ask"
  | "sending"
  /** Its channel is paused, or all posting is stopped. */
  | "held"
  /** After its hour, and still within the channel's limit. */
  | "late"
  | "yes"
  /** The owner can stop it now; if they do nothing, it goes out. */
  | "stop"
  | "handed"
  | "planned"
  | "stopped";

export function phaseOf(
  post: {
    state: PostState;
    plannedAt: string;
    postedAt: string | null;
    approvedAt: string | null;
  },
  posting: Pick<
    PostingSettings,
    "before" | "noticeHours" | "lateHours" | "paused"
  > & { stopped: boolean },
  now: number,
): PostPhase {
  const at = Date.parse(post.plannedAt);
  if (post.postedAt) return "posted";
  if (post.state === "hand") return at <= now ? "due" : "hand";
  if (post.state !== "planned" && post.state !== "handed") return post.state;
  if (now > lateAfter(at, posting.lateHours) && post.state === "planned")
    return "ask";
  if (posting.stopped || posting.paused) return "held";
  if (posting.before === "yes" && !post.approvedAt) return "yes";
  if (at <= now) return "late";
  if (posting.before === "stop" && now >= at - posting.noticeHours * HOUR_MS)
    return "stop";
  return post.state;
}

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
  watching: z.array(z.number().min(0).max(1000)).max(400).nullable(),
  /** False: the platform may still correct them. */
  final: z.boolean(),
});
export type PostNumbers = z.infer<typeof PostNumbers>;

/** Request body only. Never return validation details for this input. */
export const BufferSignIn = z.union([
  z.strictObject({
    key: z
      .string()
      .trim()
      .min(1)
      .max(2048)
      .regex(/^[!-~]+$/),
  }),
  z.strictObject({ accountId: z.uuid() }),
]);
export type BufferSignIn = z.infer<typeof BufferSignIn>;

/** Public projection only. Neither sign-in answers nor access belong here. */
export const ChannelAccounts = z.object({
  available: z.boolean(),
  bufferKeys: z
    .array(z.object({ accountId: z.uuid(), channel: z.string() }))
    .optional(),
  unchanged: z.array(z.string()).optional(),
  /** Always shown: a simulated one posts nowhere. Null: there is none. */
  kind: z.enum(["simulated", "real"]).nullable(),
  /** Those that can be connected: Meta and Google are set up one by one. */
  on: z.array(PostingPlatform),
  /** The channel's setting: its posts say that they are made with AI (FR-PO-9). */
  aiLabel: z.boolean(),
  /** The channel's list: an account whose platform is not on it gets nothing (FR-PO-12). */
  platforms: z.array(Platform),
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
      /** The videos the platform still has, and only this account can take back. */
      left: z.array(
        z.object({
          videoId: z.uuid(),
          title: z.string(),
          plannedAt: z.iso.datetime(),
          /** `goes_out`: at its hour, by itself. `unsure`: it may be online. */
          what: z.enum(["goes_out", "unsure", "hidden"]),
          /** Where the owner can remove it by hand. */
          link: z.string().nullable(),
        }),
      ),
    }),
  ),
});
export type ChannelAccounts = z.infer<typeof ChannelAccounts>;

export const AccountAction = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("connect"),
    /** A sign-in that came back; it is good for one connection. */
    signIn: z.uuid(),
    choice: z.int().nonnegative(),
    pictures: z.partialRecord(PostingPlatform, z.uuid()),
    /** Of these accounts: the platforms to put on the channel's list too. */
    add: z.array(PostingPlatform).optional(),
  }),
  z.strictObject({
    action: z.literal("add_platform"),
    platform: PostingPlatform,
  }),
  z.strictObject({ action: z.literal("check"), platform: PostingPlatform }),
  z.strictObject({
    action: z.literal("disconnect"),
    platform: PostingPlatform,
    keep: z.boolean(),
    planned: z.int().nonnegative(),
    /** The owner has seen that these stay at the platform, and disconnects anyway. */
    anyway: z.array(z.uuid()).optional(),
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
export type SignInRequest = z.infer<typeof SignInRequest>;
const Missing = z.partialRecord(
  PostingPlatform,
  z.enum(["not_linked", "not_allowed"]),
);
/** What a sign-in brought back: the Pages or channels to choose from. */
export const SignInOptions = z.array(
  z.object({
    name: z.string(),
    profiles: z.array(
      z.object({
        platform: PostingPlatform,
        name: z.string(),
        /**
         * The profile picture, for the browser to copy: the platform's public
         * address, or `simulated` for one it draws itself. Null: none.
         */
        picture: z.union([z.literal("simulated"), z.url()]).nullable(),
      }),
    ),
    missing: Missing,
  }),
);
export type SignInOptions = z.infer<typeof SignInOptions>;

/** One sign-in, from the button to the choice. Neither a code nor an access is in it. */
export const SignInAttempt = z.object({
  id: z.uuid(),
  state: z.enum(["waiting", "cancelled", "failed", "ready"]),
  /** The window of the company. Null: there is none to open. */
  url: z.url().nullable(),
  /** The way back leads to the computer the Studio runs on, and works only there. */
  backHere: z.boolean(),
  options: SignInOptions,
  /** The Pages or channels that came back with no account to use, and why. */
  without: z.array(z.object({ name: z.string(), missing: Missing })),
});
export type SignInAttempt = z.infer<typeof SignInAttempt>;
