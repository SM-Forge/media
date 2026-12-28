import { z } from "zod";
import { Id, Platform } from "../common.js";
import { Obstacle, PostingSettings } from "../posting.js";

// The one yes for a finished video of the Autopilot (#401, PRD FR-AP-5, ADR-M27):
// what the owner is shown, and what they answer.

/** Why a finished video of the Autopilot waits for the owner's yes. */
export const YES_REASONS = [
  /** Its channel's setting: "Waits for your yes". */
  "mode",
  /** Full auto, and the channel has not had `gentle` yeses yet. */
  "first",
  /** The Autopilot of its channel is switched off. */
  "off",
  /** The film, a text, the hour or an account is another one since the yes or the message. */
  "changed",
  /** The message with the Stop did not arrive in time. */
  "not_told",
  /** It was finished after its hour. */
  "missed",
  /** Its channel has no free hour. */
  "no_hour",
] as const;
export const YesReason = z.enum(YES_REASONS);
export type YesReason = z.infer<typeof YesReason>;

export const ONE_YES_STATES = [
  /** Nothing goes out without a yes. */
  "waits",
  /** It has the yes, for exactly what is shown. */
  "approved",
  /** Full auto: the owner will be told at `tellsAt`, or it goes out only with a yes. */
  "will_tell",
  /** The message arrived: it goes out unless the owner stops it. */
  "told",
  /** The channel posts without asking. */
  "free",
  /** Its hour passed by more than the channel allows: the owner decides. */
  "late",
  /** The owner said no. The video stays. */
  "no",
  /** It is being posted, or a platform has an open question: its posts say more. */
  "posting",
  "failed",
  "posted",
  /** It is being made, also again after "Change something". */
  "making",
] as const;
export type OneYesState = (typeof ONE_YES_STATES)[number];

const Hour = z.iso.datetime();

/** `GET /api/videos/:id/yes`: all that one yes approves, as it is now. 404 for a video made by hand. */
export const OneYes = z.strictObject({
  videoId: Id,
  channelId: Id,
  title: z.string(),
  state: z.enum(ONE_YES_STATES),
  /** Only while it waits. */
  why: YesReason.nullable(),
  /** The first videos of the channel: how many yeses it has, and how many it needs. */
  first: z.strictObject({ yeses: z.number(), of: z.number() }),
  /** Null: it is not stored any more, or not made yet. */
  film: z
    .strictObject({ assetId: Id, durationMs: z.number().nullable() })
    .nullable(),
  coverAssetId: Id.nullable(),
  platforms: z.array(
    z.strictObject({
      platform: Platform,
      /** `none`: it is left out there, `obstacle` says why. */
      by: z.enum(["studio", "hand", "none"]),
      account: z.string().nullable(),
      /** Its own hour, where the owner gave it another one than the rest. */
      at: Hour.nullable(),
      texts: z.array(z.strictObject({ field: z.string(), text: z.string() })),
      obstacle: Obstacle.nullable(),
    }),
  ),
  /** The hour it has. */
  hour: Hour.nullable(),
  /** The next free one: taken only when the owner chooses it. */
  next: Hour.nullable(),
  /** With `will_tell`: when the message comes. */
  tellsAt: Hour.nullable(),
  /** One scene was repaired after a check. */
  repaired: z.boolean(),
  /** Why no yes is possible now, in a sentence. Null: one is. */
  cannot: z.string().nullable(),
  /** Stands for exactly this film, cover, texts, platforms, accounts and hour. */
  seen: z.string(),
});
export type OneYes = z.infer<typeof OneYes>;

/**
 * `POST /api/videos/:id/yes`. `at`: the video's own hour, the next free one, or
 * `now` for one whose hour has passed. Anything else is refused (409), as is a
 * `seen` that is not what would go out.
 */
export const OneYesAnswer = z.strictObject({
  seen: z.string().min(1),
  at: z.union([Hour, z.literal("now")]),
});
export type OneYesAnswer = z.infer<typeof OneYesAnswer>;

/** `POST /api/videos/:id/change`: the film again. A cover or a text is changed at its step, also on a finished video. */
export const OneYesChange = z.strictObject({ what: z.literal("film") });
export type OneYesChange = z.infer<typeof OneYesChange>;

/** `GET /api/autopilot/waiting`: the finished videos that need the owner, the nearest hour first. */
export const WaitingForYes = z.array(
  OneYes.pick({
    videoId: true,
    channelId: true,
    title: true,
    state: true,
    why: true,
    hour: true,
    next: true,
    cannot: true,
    seen: true,
  }).extend({
    coverAssetId: Id.nullable(),
    durationMs: z.number().nullable(),
  }),
);
export type WaitingForYes = z.infer<typeof WaitingForYes>;

/** Of a post the Autopilot's video has: it does not follow `ChannelPosting.before`. */
export const PostOfAutopilot = z.strictObject({
  before: PostingSettings.shape.before,
  why: YesReason.nullable(),
});
export type PostOfAutopilot = z.infer<typeof PostOfAutopilot>;
