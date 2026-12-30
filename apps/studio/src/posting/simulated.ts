import {
  PLATFORM_CAN,
  PLATFORM_LABELS,
  type PlatformProblem,
  PostingPlatform,
  type PostNumbers,
} from "@media/schema";
import {
  PlatformError,
  type Access,
  type NewAccount,
  type PlatformPart,
  type Platforms,
  type PostItem,
  type PostLook,
  type SignIn,
  type SignInChoice,
  type Started,
  type Who,
} from "./platform.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ACCESS_DAYS = 60;
/** The code its sign-in gives back. */
const CODE = "simulated";
/** `.invalid` never leads anywhere (RFC 2606), and shows what this is. */
const SITE = "https://simulated.invalid";

export type Call =
  | "renew"
  | "account"
  | "start"
  | "look"
  | "publish"
  | "change"
  | "takeBack"
  | "cover"
  | "find"
  | "numbers";

const NOTHING_YET: PostNumbers = {
  views: null,
  likes: null,
  comments: null,
  shares: null,
  saves: null,
  averageWatchMs: null,
  after3s: null,
  watching: null,
  final: false,
};

/** What goes wrong with a call. */
export type Fault =
  /** It throws this, and does nothing. `no_answer`: the call never arrived. */
  | PlatformProblem
  /** It does it, and the answer gets lost. */
  | "answer_lost"
  /** `start` only: it takes the film, and finds out later that it is no good. */
  | "bad_film"
  /** `look` only: it cannot tell. */
  | "unknown"
  /** `takeBack` only: it was told, and still shows the old. */
  | "not_yet";

interface Held {
  /** The account it is in. No other one finds, changes or deletes it. */
  owner: string;
  ref: string;
  upload: string | null;
  item: PostItem;
  /** When the film is prepared; null: it has not arrived. */
  readyAt: number | null;
  bad: boolean;
  publishedAt: number | null;
  /** The address for a cover, and whether its bytes came. */
  cover: { upload: string; there: boolean } | null;
}

/**
 * A platform that only exists in memory (FR-PO-8), for the tests and for
 * development. What it does follows from the calls and the clock it was given,
 * and from nothing else.
 */
export class SimulatedPlatform implements PlatformPart {
  readonly can;
  readonly early: PlatformPart["early"];
  readonly cover: PlatformPart["cover"];
  readonly numbersOfAll?: NonNullable<PlatformPart["numbersOfAll"]>;
  /** All it was sent, in order. */
  readonly items: PostItem[] = [];
  /** Every call that arrived, in order. */
  readonly calls: Call[] = [];
  /** Told of each call: before it arrives, and when it is done but not answered yet. */
  on: ((call: Call, when: "before" | "after") => void | Promise<void>) | null =
    null;
  /** How long it prepares a film. */
  slowMs = 0;

  private readonly held: Held[] = [];
  private readonly faults: { call: Call; fault: Fault }[] = [];
  private signIns = 0;

  constructor(
    readonly platform: PostingPlatform,
    private readonly now: () => number,
  ) {
    this.can = PLATFORM_CAN[platform];
    this.cover =
      this.can.cover === "upload"
        ? (who, ref) =>
            this.answer("cover", who, () => {
              const h = this.byRef(who, ref);
              const upload = `${SITE}/${this.platform}/cover/${ref}`;
              h.cover = { upload, there: false };
              return upload;
            })
        : null;
    if (platform === "tiktok")
      this.numbersOfAll = (who, posts) =>
        this.answer("numbers", who, () => ({
          waitUntil: null,
          posts: posts.map(({ ref, link }) => {
            const h = this.held.find(
              (x) =>
                x.owner === who.externalId &&
                this.onlineSince(x) !== null &&
                (x.ref === ref || this.linkOf(x.ref) === link),
            );
            if (!h) return "missing";
            // Counted anew each day, until it is 30 days old.
            const since = this.onlineSince(h)!;
            const days = Math.min(30, Math.floor((this.now() - since) / DAY));
            const numbers = { ...this.invented(days * DAY), final: false };
            const at = new Date(since + days * DAY);
            return { ref: h.ref, reading: days > 0 ? { at, numbers } : null };
          }),
        }));
    this.early = this.can.early
      ? {
          manage: (ref) => `${SITE}/${this.platform}/manage/${ref}`,
          change: (who, ref, to) =>
            this.answer("change", who, () => {
              this.check(to.texts);
              const h = this.byRef(who, ref);
              if (this.onlineSince(h) !== null) throw this.error("refused");
              if (to.publishAt.getTime() <= this.now())
                throw this.error("refused");
              h.item = { ...h.item, ...to };
            }),
          takeBack: (who, ref) =>
            this.answer("takeBack", who, () => {
              if (this.takeFault("takeBack", "not_yet")) return "not_yet";
              const at = this.held.findIndex(
                (h) => h.owner === who.externalId && h.ref === ref,
              );
              if (at < 0) return "gone";
              if (this.onlineSince(this.held[at]!) !== null)
                throw this.error("refused");
              this.held.splice(at, 1);
              return "gone";
            }),
        }
      : null;
  }

  // What a test tells it.

  /** The next call of this kind goes wrong; told twice, the next two do. */
  next(call: Call, fault: Fault): void {
    this.faults.push({ call, fault });
  }
  /** Every access given so far is worth nothing. */
  signOut(): void {
    this.signIns += 1;
  }
  /** The worker has sent the film to the address of `start`. */
  receive(upload: string): void {
    const covered = this.held.find((x) => x.cover?.upload === upload);
    if (covered) {
      covered.cover!.there = true;
      return;
    }
    const h = this.held.find((x) => x.upload === upload);
    if (!h) throw this.error("refused");
    h.readyAt ??= this.now() + this.slowMs;
  }
  /** How many posts the public sees. */
  get online(): number {
    return this.held.filter((h) => this.onlineSince(h) !== null).length;
  }
  /** How many videos have the cover that was sent on its own. */
  get covers(): number {
    return this.held.filter((h) => h.cover?.there).length;
  }
  /** What the public sees, in order: the texts of each post, and since when. */
  get posts(): (Pick<PostItem, "texts" | "aiLabel"> & {
    since: number;
    ref: string;
    owner: string;
  })[] {
    return this.held.flatMap((h) => {
      const since = this.onlineSince(h);
      const { ref, owner, item } = h;
      return since === null
        ? []
        : [{ texts: item.texts, aiLabel: item.aiLabel, since, ref, owner }];
    });
  }
  /** Somebody deleted it there. */
  lose(ref: string): void {
    const at = this.held.findIndex((h) => h.ref === ref);
    if (at >= 0) this.held.splice(at, 1);
  }
  /** What a sign-in gives now. */
  newAccount(n = 1): NewAccount {
    return {
      externalId: `${CODE}-${this.platform}-${n}`,
      name: `Simulated ${PLATFORM_LABELS[this.platform]} ${n}`,
      ...this.access(),
    };
  }

  // The platform.

  renew(who: Who): Promise<Access> {
    return this.answer("renew", who, () => this.access());
  }

  account(who: Who): ReturnType<PlatformPart["account"]> {
    return this.answer("account", who, () => ({
      name: `Simulated ${PLATFORM_LABELS[this.platform]} ${who.externalId.split("-").at(-1)}`,
      pictureUrl: `${SITE}/${this.platform}/picture.png`,
      followers: this.platform === "tiktok" ? null : 100 + this.online,
    }));
  }

  start(who: Who, item: PostItem): Promise<Started> {
    const bad = this.takeFault("start", "bad_film");
    return this.answer("start", who, () => {
      this.check(item.texts);
      this.withinLimit(who);
      const n = this.items.push(item);
      const upload =
        this.can.film === "upload"
          ? `${SITE}/${this.platform}/upload/${n}`
          : null;
      const ref = `${CODE}-post-${n}`;
      this.held.push({
        owner: who.externalId,
        ref,
        upload,
        item,
        readyAt: upload ? null : this.now() + this.slowMs,
        bad,
        publishedAt: null,
        cover: null,
      });
      return upload ? { ref: null, upload } : { ref, upload: null };
    });
  }

  look(who: Who, post: Started): Promise<PostLook> {
    const blind = this.takeFault("look", "unknown");
    return this.answer("look", who, (): PostLook => {
      if (blind) return { state: "unknown" };
      const h = this.held.find(
        (x) =>
          x.owner === who.externalId &&
          (post.ref === null ? x.upload === post.upload : x.ref === post.ref),
      );
      if (!h) return { state: "gone" };
      const { ref } = h;
      if (h.readyAt === null || h.readyAt > this.now())
        return { state: "waiting" };
      if (h.bad) return { state: "refused", problem: "film_refused" };
      if (this.onlineSince(h) !== null)
        return { state: "online", ref, link: this.linkOf(ref) };
      return { state: h.item.publishAt ? "scheduled" : "ready", ref };
    });
  }

  publish(who: Who, ref: string): Promise<void> {
    return this.answer("publish", who, () => {
      const h = this.byRef(who, ref);
      if (this.onlineSince(h) !== null) return;
      if (h.bad || h.readyAt === null || h.readyAt > this.now())
        throw this.error("refused");
      this.withinLimit(who);
      h.publishedAt = this.now();
    });
  }

  find(who: Who, link: string): Promise<string | null> {
    return this.answer(
      "find",
      who,
      () =>
        this.held.find(
          (h) =>
            h.owner === who.externalId &&
            this.onlineSince(h) !== null &&
            this.linkOf(h.ref) === link,
        )?.ref ?? null,
    );
  }

  /** Invented, and always the same for a post of the same age. */
  numbers(who: Who, ref: string): Promise<PostNumbers> {
    return this.answer("numbers", who, () => {
      const since = this.onlineSince(this.byRef(who, ref));
      if (since === null) throw this.error("refused");
      return this.invented(this.now() - since);
    });
  }

  private invented(age: number): PostNumbers {
    const views = Math.floor((1000 * age) / (age + DAY));
    const instagram = this.platform === "instagram";
    // It can be late: on the first day it tells nothing yet.
    if (instagram && age < DAY) return NOTHING_YET;
    return {
      views,
      likes: Math.floor(views / 25),
      comments: Math.floor(views / 250),
      shares: Math.floor(views / 100),
      saves: instagram ? Math.floor(views / 70) : null,
      averageWatchMs: 20_000,
      // Instagram gives the first seconds, Facebook and YouTube a curve.
      after3s: instagram ? 0.55 : null,
      watching:
        instagram || this.platform === "tiktok"
          ? null
          : [1, 0.75, 0.6, 0.5, 0.45],
      final: age >= 2 * DAY,
    };
  }

  private access(): Access {
    return {
      secret: `${CODE}-access-${this.platform}-${this.signIns}`,
      endsAt:
        this.platform === "youtube_shorts"
          ? null
          : new Date(this.now() + ACCESS_DAYS * DAY),
    };
  }

  /** One call: what was told to go wrong, the access, then the work itself. */
  private async answer<T>(call: Call, who: Who, work: () => T): Promise<T> {
    await this.on?.(call, "before");
    const at = this.faults.findIndex(
      (f) =>
        f.call === call &&
        !["bad_film", "unknown", "not_yet"].includes(f.fault),
    );
    const [told] = at < 0 ? [] : this.faults.splice(at, 1);
    const lost = told?.fault === "answer_lost";
    if (told && !lost) throw this.error(told.fault as PlatformProblem);
    if (who.secret !== this.access().secret) throw this.error("sign_in");
    this.calls.push(call);
    const result = work();
    await this.on?.(call, "after");
    if (lost) throw this.error("no_answer");
    return result;
  }

  /** Those that change an answer instead of being one. */
  private takeFault(call: Call, fault: Fault): boolean {
    const at = this.faults.findIndex((f) => f.call === call);
    if (this.faults[at]?.fault !== fault) return false;
    this.faults.splice(at, 1);
    return true;
  }

  private error(problem: PlatformProblem, retryAt?: number): PlatformError {
    return new PlatformError(
      this.platform,
      problem,
      problem === "limit" ? new Date(retryAt ?? this.now() + HOUR) : null,
    );
  }

  private byRef(who: Who, ref: string): Held {
    const h = this.held.find(
      (x) => x.owner === who.externalId && x.ref === ref,
    );
    if (!h) throw this.error("refused");
    return h;
  }

  private linkOf(ref: string): string {
    return `${SITE}/${this.platform}/${ref}`;
  }

  private onlineSince({ readyAt, bad, publishedAt, item }: Held) {
    if (publishedAt !== null) return publishedAt;
    if (bad || readyAt === null || !item.publishAt) return null;
    const at = Math.max(readyAt, item.publishAt.getTime());
    return at <= this.now() ? at : null;
  }

  private withinLimit(who: Who): void {
    const today = this.held
      .filter((h) => h.owner === who.externalId)
      .map((h) => this.onlineSince(h))
      .filter((at) => at !== null && at > this.now() - DAY) as number[];
    if (today.length >= this.can.postsPerDay)
      throw this.error("limit", Math.min(...today) + DAY);
  }

  private check(texts: PostItem["texts"]): void {
    const { texts: limits, refuses, maxHashtags } = this.can;
    for (const [field, max] of Object.entries(limits)) {
      const text = texts[field];
      if (
        !text ||
        (max !== null && text.length > max) ||
        [...refuses].some((c) => text.includes(c)) ||
        (maxHashtags !== null && text.split("#").length - 1 > maxHashtags)
      )
        throw this.error("text_refused");
    }
  }
}

/** The window of a company, which sends the owner straight back. */
export class SimulatedSignIn implements SignIn {
  readonly platforms: readonly PostingPlatform[];
  /** Those the owner does not tick, or that are not linked. */
  missing: SignInChoice["missing"] = {};

  constructor(private readonly parts: readonly SimulatedPlatform[]) {
    this.platforms = parts.map((p) => p.platform);
  }

  url({ state, redirectUri }: { state: string; redirectUri: string }): string {
    const url = new URL(redirectUri);
    url.searchParams.set("code", CODE);
    url.searchParams.set("state", state);
    return url.toString();
  }

  /** Two to choose from. The second Page has no Instagram account. */
  async finish({ code }: { code: string }): Promise<SignInChoice[]> {
    if (code !== CODE) throw new PlatformError(this.platforms[0]!, "sign_in");
    const choice = (n: number, missing: SignInChoice["missing"]) => ({
      name: `Simulated ${n}`,
      accounts: Object.fromEntries(
        this.parts
          .filter((p) => !missing[p.platform])
          .map((p) => [p.platform, p.newAccount(n)]),
      ),
      missing,
    });
    return [
      choice(1, { ...this.missing }),
      choice(2, {
        ...this.missing,
        ...(this.platforms.includes("instagram") && {
          instagram: "not_linked" as const,
        }),
      }),
    ].filter((c) => Object.keys(c.accounts).length > 0);
  }
}

export interface SimulatedPlatforms extends Platforms {
  parts: Record<PostingPlatform, SimulatedPlatform>;
  signIns: readonly SimulatedSignIn[];
}

/**
 * The platforms and their sign-ins, on the clock they are given.
 * `byItself`: a film they want as bytes arrives without a worker, for
 * development. Nothing leads to their addresses.
 */
export function simulatedPlatforms(
  now: () => number,
  byItself = false,
): SimulatedPlatforms {
  const parts = {
    tiktok: new SimulatedPlatform("tiktok", now),
    instagram: new SimulatedPlatform("instagram", now),
    facebook: new SimulatedPlatform("facebook", now),
    youtube_shorts: new SimulatedPlatform("youtube_shorts", now),
  };
  return {
    kind: "simulated",
    on: PostingPlatform.options,
    parts,
    signIns: [
      new SimulatedSignIn([parts.instagram, parts.facebook]),
      new SimulatedSignIn([parts.youtube_shorts]),
      new SimulatedSignIn([parts.tiktok]),
    ],
    ...(byItself && {
      receive: (upload) => parts.youtube_shorts.receive(upload),
    }),
  };
}
