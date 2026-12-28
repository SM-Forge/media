import { createHash } from "node:crypto";
import { PLATFORM_CAN, type PostNumbers } from "@media/schema";
import { z } from "zod";
import {
  PlatformError,
  type Access,
  type PlatformPart,
  type PostItem,
  type PostLook,
  type Started,
  type Who,
} from "../platform.js";
import { counted } from "./http.js";
import {
  insight,
  Insights,
  MetaRefusal,
  olderThan,
  problemOfSubcode,
  SETTLED_MS,
  type Meta,
} from "./meta.js";

// Instagram, "Instagram API with Facebook Login"
// (developers.facebook.com/documentation/instagram-platform, read 2026-12-28):
// "Content Publishing", "IG User Media", "IG Container", "IG User Media
// Publish", "IG Media", "Instagram Media Insights".

const Id = z.string().regex(/^\d+$/);
const Media = z.object({
  id: Id,
  caption: z.string().optional(),
  permalink: z.url({ protocol: /^https$/ }).optional(),
  shortcode: z.string().optional(),
  timestamp: z.string().optional(),
  media_product_type: z.string().optional(),
});
type Media = z.infer<typeof Media>;
const MediaPage = z.object({
  data: z.array(Media),
  paging: z
    .object({
      next: z.string().optional(),
      cursors: z.object({ after: z.string().optional() }).optional(),
    })
    .optional(),
});
const FIELDS = "id,caption,permalink,shortcode,timestamp,media_product_type";
/** Of 100 each. The newest come first, and up to 10 000 are given. */
const MAX_PAGES = 10;
const MINUTE = 60_000;

/** "Captions don't include the @ symbol unless …": it and spaces do not count. */
const mark = (caption: string) =>
  createHash("sha256")
    .update(caption.replace(/[@\s]/g, ""))
    .digest("hex")
    .slice(0, 16);

/**
 * What Instagram prepared, until it is a post with an id of its own. Nothing of
 * a container leads to its post: so the account, the time and the caption
 * are kept with it. The account also tells whose it is without asking.
 */
interface Container {
  owner: string;
  id: string;
  at: number;
  mark: string;
}
const refOf = (c: Container) => `c.${c.owner}.${c.id}.${c.at}.${c.mark}`;
function containerOf(ref: string): Container | undefined {
  const [, owner, id, at, its] =
    /^c\.(\d+)\.(\d+)\.(\d+)\.([\da-f]{16})$/.exec(ref) ?? [];
  return owner && id && at && its
    ? { owner, id, at: Number(at), mark: its }
    : undefined;
}

export class Instagram implements PlatformPart {
  readonly platform = "instagram" as const;
  readonly can = PLATFORM_CAN.instagram;
  readonly early = null;
  readonly cover = null;
  /** The post each container became, while this process lives: a shortcut, no more. */
  private readonly posted = new Map<string, string>();

  constructor(private readonly meta: Meta) {}

  /** The access of a Page has no end date: it is only checked. */
  async renew(who: Who): Promise<Access> {
    await this.meta.signedIn(this.platform, who);
    return { secret: who.secret, endsAt: null };
  }

  async account(who: Who): ReturnType<PlatformPart["account"]> {
    const its = await this.get(
      who,
      who.externalId,
      "username,followers_count,profile_picture_url",
      z.object({
        username: z.string().min(1),
        followers_count: z.unknown().optional(),
        profile_picture_url: z.string().optional(),
      }),
    );
    return {
      name: its.username,
      pictureUrl: its.profile_picture_url ?? null,
      followers: counted(its.followers_count),
    };
  }

  async start(who: Who, item: PostItem): Promise<Started> {
    const caption = item.texts.caption ?? "";
    const { id } = await this.meta.graph(
      this.platform,
      who,
      "POST",
      `${who.externalId}/media`,
      {
        media_type: "REELS",
        video_url: item.film.url ?? undefined,
        cover_url: item.coverUrl ?? undefined,
        caption,
        share_to_feed: "true",
        is_ai_generated: item.aiLabel ? "true" : undefined,
      },
      z.object({ id: Id }),
    );
    return {
      ref: refOf({
        owner: who.externalId,
        id,
        at: Math.floor(this.meta.now() / 1000),
        mark: mark(caption),
      }),
      upload: null,
    };
  }

  async look(who: Who, { ref }: Started): Promise<PostLook> {
    const c = ref === null ? undefined : containerOf(ref);
    if (ref !== null && !c && Id.safeParse(ref).success)
      return this.lookAtPost(who, ref);
    if (!c || c.owner !== who.externalId) {
      // It was never this account's. Whether the access is good is still worth asking.
      await this.meta.signedIn(this.platform, who);
      return { state: "gone" };
    }
    let its: Awaited<ReturnType<Instagram["container"]>>;
    try {
      its = await this.container(who, c);
    } catch (error) {
      // "Possible permission error", "Temporary error": no word on what happened.
      if (error instanceof MetaRefusal && error.unreadable)
        return { state: "unknown" };
      throw error;
    }
    switch (its.status_code) {
      case "IN_PROGRESS":
        return { state: "waiting" };
      case "FINISHED":
        return { state: "ready", ref: refOf(c) };
      case "PUBLISHED":
        return this.online(who, c);
      // "Was not published within 24 hours and has expired."
      case "EXPIRED":
        return { state: "gone" };
      // "Failed to complete the publishing process"; `status` has the reason.
      case "ERROR": {
        const code = Number(/\d{7}/.exec(String(its.status))?.[0]);
        const problem = problemOfSubcode(code) ?? "refused";
        return {
          state: "refused",
          problem: problem === "no_answer" ? "refused" : problem,
        };
      }
      default:
        return { state: "unknown" };
    }
  }

  /**
   * The container says itself whether it was published, so it is asked first:
   * no page says what a second `media_publish` of the same one does.
   */
  async publish(who: Who, ref: string): Promise<void> {
    const c = containerOf(ref);
    if (!c || c.owner !== who.externalId) {
      await this.meta.signedIn(this.platform, who);
      throw new PlatformError(this.platform, "refused");
    }
    const { status_code } = await this.container(who, c);
    if (status_code === "PUBLISHED") return;
    if (status_code !== "FINISHED")
      throw new PlatformError(this.platform, "refused");
    const { id } = await this.meta.graph(
      this.platform,
      who,
      "POST",
      `${who.externalId}/media_publish`,
      { creation_id: c.id },
      z.object({ id: Id }),
    );
    this.posted.set(c.id, id);
  }

  async find(who: Who, link: string): Promise<string | null> {
    const code = shortcodeOf(link);
    if (!code) {
      await this.meta.signedIn(this.platform, who);
      return null;
    }
    const { found } = await this.search(who, (m) => m.shortcode === code);
    return found?.id ?? null;
  }

  async numbers(who: Who, ref: string): Promise<PostNumbers> {
    const c = containerOf(ref);
    const id = c ? (await this.postOf(who, c))?.id : ref;
    if (!id || !Id.safeParse(id).success) {
      await this.meta.signedIn(this.platform, who);
      throw new PlatformError(this.platform, "refused");
    }
    const { timestamp } = await this.get(who, id, "id,timestamp", Media);
    const main = await this.insights(who, id, [
      "views",
      "likes",
      "comments",
      "shares",
      "saved",
      "ig_reels_avg_watch_time",
    ]);
    // "In development": one metric that is not known refuses the whole request.
    const skip = await this.insights(who, id, ["reels_skip_rate"]).catch(
      (error: unknown) => {
        if (error instanceof PlatformError && error.problem === "refused")
          return { data: [] };
        throw error;
      },
    );
    const count = (name: string) => counted(insight(main, name));
    return {
      views: count("views"),
      likes: count("likes"),
      comments: count("comments"),
      shares: count("shares"),
      saves: count("saved"),
      // Its unit is not on the page: thousandths of a second, as Facebook says
      // of its own. #374 compares it with the app (ADR-M23).
      averageWatchMs: count("ig_reels_avg_watch_time"),
      after3s: stayed(insight(skip, "reels_skip_rate")),
      watching: null,
      final: olderThan(timestamp, SETTLED_MS, this.meta.now()),
    };
  }

  private get<T extends z.ZodType>(
    who: Who,
    path: string,
    fields: string,
    schema: T,
  ): Promise<z.infer<T>> {
    return this.meta.graph(this.platform, who, "GET", path, { fields }, schema);
  }

  private insights(who: Who, id: string, metrics: string[]) {
    return this.meta.graph(
      this.platform,
      who,
      "GET",
      `${id}/insights`,
      { metric: metrics.join(",") },
      Insights,
    );
  }

  private container(who: Who, c: Container) {
    return this.get(
      who,
      c.id,
      "status_code,status",
      z.object({ status_code: z.string(), status: z.unknown().optional() }),
    );
  }

  /** It is out: that is sure. Which post it is, the list of the account tells. */
  private async online(who: Who, c: Container): Promise<PostLook> {
    const its = await this.postOf(who, c);
    if (its?.permalink)
      return { state: "online", ref: its.id, link: its.permalink };
    const { name } = await this.account(who);
    return {
      state: "online",
      ref: refOf(c),
      link: `https://www.instagram.com/${encodeURIComponent(name)}/`,
    };
  }

  private async postOf(who: Who, c: Container): Promise<Media | undefined> {
    const known = this.posted.get(c.id);
    if (known)
      try {
        return await this.get(who, known, FIELDS, Media);
      } catch (error) {
        if (!(error instanceof MetaRefusal && error.unreadable)) throw error;
      }
    const since = c.at * 1000 - MINUTE;
    const isIt = (m: Media) =>
      m.media_product_type === "REELS" &&
      Date.parse(m.timestamp ?? "") >= since &&
      mark(m.caption ?? "") === c.mark;
    // The same words twice: the older one, as the newer had a container of its own.
    let its: Media | undefined;
    await this.search(
      who,
      (m) => {
        if (isIt(m)) its = m;
        return false;
      },
      Math.floor(since / 1000),
    );
    return its;
  }

  private async lookAtPost(who: Who, id: string): Promise<PostLook> {
    try {
      const { permalink } = await this.get(who, id, FIELDS, Media);
      return permalink
        ? { state: "online", ref: id, link: permalink }
        : { state: "unknown" };
    } catch (error) {
      if (!(error instanceof MetaRefusal && error.unreadable)) throw error;
    }
    // Not readable can be a missing permission too: only the whole list proves it.
    const { found, whole } = await this.search(who, (m) => m.id === id);
    if (found?.permalink)
      return { state: "online", ref: id, link: found.permalink };
    return { state: whole && !found ? "gone" : "unknown" };
  }

  /** The posts of the account, newest first. `whole`: there is no more of them. */
  private async search(
    who: Who,
    wanted: (m: Media) => boolean,
    since?: number,
  ): Promise<{ found?: Media; whole: boolean }> {
    let after: string | undefined;
    for (let i = 0; i < MAX_PAGES; i += 1) {
      const page = await this.meta.graph(
        this.platform,
        who,
        "GET",
        `${who.externalId}/media`,
        {
          fields: FIELDS,
          limit: "100",
          since: since === undefined ? undefined : String(since),
          after,
        },
        MediaPage,
      );
      const found = page.data.find(wanted);
      if (found) return { found, whole: false };
      after = page.paging?.next && page.paging.cursors?.after;
      if (!after) return { whole: true };
    }
    return { whole: false };
  }
}

/** `https://www.instagram.com/reel/<code>/`, with or without the name before it. */
function shortcodeOf(link: string): string | undefined {
  const url = URL.canParse(link) ? new URL(link) : undefined;
  if (!url || !/(^|\.)instagram\.com$/.test(url.hostname)) return undefined;
  return /\/(?:reels?|p|tv)\/([\w-]+)/.exec(url.pathname)?.[1];
}

/**
 * "The percentage of views from people who skipped during the first 3 seconds",
 * and in the same line a number divided by a number. Above 1 it can only be
 * the first; up to 1 it is read as the second (#374, ADR-M23).
 */
function stayed(value: unknown): number | null {
  if (typeof value !== "number" || !(value >= 0 && value <= 100)) return null;
  return 1 - (value > 1 ? value / 100 : value);
}
