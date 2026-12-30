import {
  PLATFORM_LABELS,
  type PlatformCan,
  type PlatformProblem,
  type PostingPlatform,
  type PostNumbers,
} from "@media/schema";

// The one interface to a platform (ADR-M20). No other code names a platform's
// API. `test/helpers/platform-contract.ts` holds the tests every part passes.

/** Everything a part throws on purpose. It never carries the platform's own words. */
export class PlatformError extends Error {
  constructor(
    platform: PostingPlatform,
    readonly problem: PlatformProblem,
    /** With `limit`: when it is worth another try, if the platform says so. */
    readonly retryAt: Date | null = null,
  ) {
    super(`${PLATFORM_LABELS[platform]}: ${problem}`);
    this.name = "PlatformError";
  }
}

/** What a sign-in gives, or its renewal. Only the platform's own part reads it. */
export interface Access {
  /** A secret: sealed in the database, never logged. */
  secret: string;
  /** When the owner must have signed in again; null: it does not end by itself. */
  endsAt: Date | null;
}

/** What a platform says of the access it has. `endsAt` left out: it did not say. */
type Said = Partial<Pick<Access, "endsAt">>;

export interface NewAccount extends Access {
  /** The platform's id of the account. */
  externalId: string;
  name: string;
}

/** In whose name a call is made. */
export type Who = Pick<NewAccount, "externalId" | "secret"> & {
  /** Ends the call at its time limit (`timed`): every request of a part takes it. */
  signal?: AbortSignal;
};

export interface PostItem {
  /** A link that expires; null for a platform that wants the bytes: it gets the size. */
  film: { url: string | null; bytes: number };
  /** A link that expires; null: the platform takes a picture of the film. */
  coverUrl: string | null;
  /** The keys are those of `can.texts`. */
  texts: Readonly<Record<string, string>>;
  aiLabel: boolean;
  /**
   * Only with `can.early`: it publishes the video itself at this hour. The
   * Studio gives none here: `early.change` does, once the film is there. So a
   * film that arrives after a Stop never goes online.
   */
  publishAt: Date | null;
}

/** What to store before anything else happens: with it the post is found again. */
export type Started =
  | { ref: string; upload: null }
  /** Whoever has this address can send the film: a secret. The id comes with the bytes. */
  | { ref: null; upload: string };

export type PostLook =
  /** The film has not arrived, or is being prepared. */
  | { state: "waiting" }
  /** `publish` can be called. */
  | { state: "ready"; ref: string }
  /** It goes online by itself at the hour it was given. */
  | { state: "scheduled"; ref: string }
  /** `ref` can be another one than before: store it. */
  | { state: "online"; ref: string; link: string }
  | { state: "refused"; problem: PlatformProblem }
  /** The platform does not have it (any more). */
  | { state: "gone" }
  /** It cannot be told: ask the owner, never send again. */
  | { state: "unknown" };

/** A post the Studio follows: by the platform's id of it, or by its link. */
export interface Followed {
  ref: string | null;
  link: string | null;
}
/** What the list of all posts says of one of them. */
export type Listed =
  | {
      ref: string;
      /** With the time the numbers are from; null: none are given yet. */
      reading: { at: Date; numbers: PostNumbers } | null;
    }
  /** The account has no such post. */
  | "missing"
  /** Not among those that were read, and there are more. */
  | "unknown";
export interface ListedPosts {
  /** In the order they were asked for. */
  posts: Listed[];
  /** Until when no numbers are to be asked for: posting needs the calls that are left. */
  waitUntil: Date | null;
}

/**
 * One platform. Sending has two halves, so that no answer that gets lost can
 * lead to a second post: `start` shows nothing to anybody, and by the time of
 * `publish` the Studio has stored what `look` needs.
 */
export interface PlatformPart {
  readonly platform: PostingPlatform;
  readonly can: PlatformCan;

  /** A new access before the old one ends. */
  renew(who: Who): Promise<Pick<Access, "secret"> & Said>;
  /** The account as it is now; throws when it may not post. */
  account(who: Who): Promise<
    {
      name: string;
      /** A link that expires, to copy from. */
      pictureUrl: string | null;
      followers: number | null;
    } & Said
  >;

  start(who: Who, item: PostItem): Promise<Started>;
  /**
   * `keep` stores another ref before a call that makes something, and throws
   * when this look is over: then nothing is made. Only TikTok makes something here.
   */
  look(
    who: Who,
    post: Started,
    keep?: (ref: string) => Promise<void>,
  ): Promise<PostLook>;
  /**
   * Online now, whatever its hour was. Asked twice, it is online once. The
   * item is that of `start`: Facebook takes the text only here.
   */
  publish(
    who: Who,
    ref: string,
    item: Pick<PostItem, "texts" | "aiLabel">,
    /** For a part that asks several things before it is online (TikTok). */
    more?: {
      /** Whether it is wanted as it is; false: it stops there, `cancelled`. */
      still?: () => Promise<boolean>;
      /** The owner has just said that it is not there. */
      again?: boolean;
    },
  ): Promise<void | "cancelled">;

  /**
   * Only where what `start` and `look` made stays there for good: removes it if
   * it is still hidden. Asked twice, it is no error. The ref of what is not hidden
   * any more, and stays; null: nothing can be seen. It throws when it cannot tell.
   */
  discard?(who: Who, ref: string): Promise<string | null>;

  /**
   * Only with `can.cover: "upload"`: an address for the bytes of the cover of
   * a video it has. A secret, as that of `start`.
   */
  readonly cover:
    | ((
        who: Who,
        ref: string,
        file: { bytes: number; mime: string },
      ) => Promise<string>)
    | null;

  /** What can be done with a video it has before the hour; null without `can.early`. */
  readonly early: {
    /** Where the owner does it by hand, when the Studio cannot. */
    manage(ref: string): string;
    /** Gives a video without an hour one, too. Asked twice, it is no error. */
    change(
      who: Who,
      ref: string,
      to: { publishAt: Date; texts: PostItem["texts"] },
    ): Promise<void>;
    /**
     * It will not appear. Asked twice, it is no error. `not_yet`: it was told,
     * and what it shows is still the old: nothing is wrong, ask again soon.
     */
    takeBack(who: Who, ref: string): Promise<"gone" | "not_yet">;
  } | null;

  /** The post of this account at a link the owner pasted; null: none. */
  find(who: Who, link: string): Promise<string | null>;
  numbers(who: Who, ref: string): Promise<PostNumbers>;
  /**
   * Only where one question tells the numbers of all posts, and questions are
   * few: then each account is read once a day for 30 days (ADR-M33), and not
   * post by post. It gives no followers. `since`: the oldest of these posts.
   */
  numbersOfAll?(
    who: Who,
    posts: readonly Followed[],
    since: Date,
  ): Promise<ListedPosts>;
}

/** Why an account did not come back from a sign-in that covers it. */
export type MissingReason =
  /** The owner did not tick it in the platform's window. */
  | "not_allowed"
  /** Instagram: not a professional account, or not linked to this Page. */
  | "not_linked";

/** One of the Pages or channels to choose from, with all that belongs to it. */
export interface SignInChoice {
  /** A profile picture already returned with the account list. */
  pictureUrl?: string | null;
  name: string;
  accounts: Partial<Record<PostingPlatform, NewAccount>>;
  missing: Partial<Record<PostingPlatform, MissingReason>>;
}

/** One window of a company. Instagram and Facebook share one. */
export interface SignIn {
  readonly platforms: readonly PostingPlatform[];
  url(back: {
    /** Comes back with the code: only the sign-in that was begun here is taken. */
    state: string;
    redirectUri: string;
    /** PKCE (RFC 7636, S256), where the company knows it. */
    challenge: string;
    /** Fewer permissions, for a Page the owner does not post to. */
    instagramOnly: boolean;
  }): string;
  /** Works once: a code is good for one use. */
  finish(answer: {
    code: string;
    redirectUri: string;
    verifier: string;
    instagramOnly: boolean;
    signal: AbortSignal;
  }): Promise<SignInChoice[]>;
}

export interface Platforms {
  kind: "simulated" | "real";
  /** Those that can be connected: each switches on by itself. */
  on: readonly PostingPlatform[];
  parts: Record<PostingPlatform, PlatformPart>;
  signIns: readonly SignIn[];
  bufferChoices?(key: string, signal: AbortSignal): Promise<SignInChoice[]>;
  /** Only the simulated ones: takes what a worker would send to an address. */
  receive?(upload: string): void;
}

/** How long one call may take. After it nobody knows whether it was done. */
export const CALL_MS = 30_000;
/** YouTube cannot safely remove an hour within this window. */
export const NEAR_MS = CALL_MS + 30_000;

/**
 * One call with its time limit. Whatever a part throws comes out as a
 * `PlatformError`: what it did not expect says nothing about what was done.
 */
export async function timed<T>(
  platform: PostingPlatform,
  who: Who,
  work: (who: Who) => Promise<T>,
  ms = CALL_MS,
): Promise<T> {
  const limit = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work({ ...who, signal: limit.signal }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new PlatformError(platform, "no_answer"));
          limit.abort();
        }, ms);
      }),
    ]);
  } catch (error) {
    throw error instanceof PlatformError
      ? error
      : new PlatformError(platform, "no_answer");
  } finally {
    clearTimeout(timer);
  }
}
