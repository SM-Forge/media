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
import { counted, isOk, request } from "./http.js";
import {
  insight,
  Insights,
  MetaRefusal,
  olderThan,
  SETTLED_MS,
  type Meta,
} from "./meta.js";

// Reels of a Facebook Page (developers.facebook.com/documentation, read
// 2026-12-28): "Reels Publishing API"; "Page Video Reels", "Video" and "Video
// Insights" in the Graph API reference v27.0.

const Id = z.string().regex(/^\d+$/);
const UPLOAD_HOST = "rupload.facebook.com";
/** How long the answer to `start` waits for Facebook to fetch the film. */
const FETCH_MS = 10_000;
const FETCH_MAX_MS = 5 * 60_000;
/** An accepted post that still looks unposted is waited for this long. */
const ACCEPTED_MS = 60 * 60_000;
/** A share cannot be 10 times all: such numbers are percentages. */
const PERCENT_FROM = 10;
const MAX_PAGES = 10;

const Phase = z
  .object({ status: z.string().optional(), error: z.unknown().optional() })
  .optional();
const Status = z.object({
  status: z.object({
    video_status: z.string().optional(),
    uploading_phase: Phase,
    processing_phase: Phase,
    publishing_phase: z
      .object({
        status: z.string().optional(),
        publish_status: z.string().optional(),
        error: z.unknown().optional(),
      })
      .optional(),
  }),
});
type Status = z.infer<typeof Status>["status"];
const ReelPage = z.object({
  data: z.array(z.object({ id: Id })),
  paging: z
    .object({
      next: z.string().optional(),
      cursors: z.object({ after: z.string().optional() }).optional(),
    })
    .optional(),
});

/** The page has both words for the same. */
const done = (status: string | undefined) =>
  status === "completed" || status === "complete";
const failed = (
  phase: {
    status?: string | undefined;
    publish_status?: string | undefined;
    error?: unknown;
  } = {},
) =>
  phase.status === "error" ||
  phase.publish_status === "error" ||
  (phase.error !== undefined && phase.error !== null);

/** The Page is part of what is stored: another one never had this video. */
const refOf = (page: string, video: string) => `${page}.${video}`;
function videoOf(who: Who, ref: string | null): string | undefined {
  const [page, video, more] = (ref ?? "").split(".");
  return page === who.externalId &&
    more === undefined &&
    Id.safeParse(video).success
    ? video
    : undefined;
}

export class Facebook implements PlatformPart {
  readonly platform = "facebook" as const;
  readonly can = PLATFORM_CAN.facebook;
  readonly early = null;
  readonly cover = null;
  /** The videos whose publishing Facebook has accepted, while this process lives. */
  private readonly accepted = new Map<string, number>();

  constructor(
    private readonly meta: Meta,
    private readonly fetchMs = FETCH_MS,
  ) {}

  async renew(who: Who): Promise<Access> {
    await this.meta.signedIn(this.platform, who);
    return { secret: who.secret, endsAt: null };
  }

  async account(who: Who): ReturnType<PlatformPart["account"]> {
    const its = await this.get(
      who,
      who.externalId,
      "name,followers_count,picture{url}",
      z.object({
        name: z.string().min(1),
        followers_count: z.unknown().optional(),
        picture: z
          .object({ data: z.object({ url: z.string().optional() }) })
          .optional()
          .catch(undefined),
      }),
    );
    return {
      name: its.name,
      pictureUrl: its.picture?.data.url ?? null,
      followers: counted(its.followers_count),
    };
  }

  /**
   * A session, and then the address of the film: Facebook fetches it. That can
   * take longer than a call may. The session has the id by then, and `look`
   * tells how far it got; so its answer is not waited for long.
   */
  async start(who: Who, item: PostItem): Promise<Started> {
    const { video_id, upload_url } = await this.meta.graph(
      this.platform,
      who,
      "POST",
      `${who.externalId}/video_reels`,
      { upload_phase: "start" },
      z.object({ video_id: Id, upload_url: z.string() }),
    );
    const to = URL.canParse(upload_url) ? new URL(upload_url) : undefined;
    if (to?.protocol !== "https:" || to.hostname !== UPLOAD_HOST)
      throw new PlatformError(this.platform, "no_answer");
    const fetching = this.fetchFilm(who, to, item.film.url ?? "");
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        fetching,
        new Promise((resolve) => {
          timer = setTimeout(resolve, this.fetchMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    return { ref: refOf(who.externalId, video_id), upload: null };
  }

  /** Throws only when Facebook said no: without an answer, `look` tells. */
  private async fetchFilm(who: Who, to: URL, film: string): Promise<void> {
    const answer = await request(this.meta.fetchImpl, this.platform, {
      method: "POST",
      url: to,
      headers: { authorization: `OAuth ${who.secret}`, file_url: film },
      signal: AbortSignal.timeout(FETCH_MAX_MS),
    }).catch(() => undefined);
    if (!answer || answer.status >= 500) return;
    const said = z.object({ success: z.boolean() }).safeParse(answer.body);
    if (!isOk(answer) || (said.success && !said.data.success))
      throw new PlatformError(
        this.platform,
        answer.status === 401 ? "sign_in" : "film_refused",
      );
  }

  async look(who: Who, { ref }: Started): Promise<PostLook> {
    const video = videoOf(who, ref);
    if (!video) {
      await this.meta.signedIn(this.platform, who);
      return { state: "gone" };
    }
    let status: Status;
    try {
      status = await this.status(who, video);
    } catch (error) {
      if (!(error instanceof MetaRefusal && error.unreadable)) throw error;
      return { state: (await this.isGone(who, video)) ? "gone" : "unknown" };
    }
    const its = refOf(who.externalId, video);
    const { publishing_phase: out, uploading_phase, processing_phase } = status;
    if (isPublished(status))
      return { state: "online", ref: its, link: linkOf(video) };
    // Nothing here gives it an hour: somebody else did.
    if (out?.publish_status === "scheduled") return { state: "unknown" };
    // "published" next to anything but the end of the phase: no page says what
    // that means. It is asked again, and nothing else is sent.
    if (out?.publish_status === "published") return { state: "waiting" };
    // "The video is expired and must be uploaded again."
    if (status.video_status === "expired") return { state: "gone" };
    if (failed(out)) return { state: "refused", problem: "refused" };
    if (
      ["error", "upload_failed"].includes(status.video_status ?? "") ||
      failed(uploading_phase) ||
      failed(processing_phase)
    )
      return { state: "refused", problem: "film_refused" };
    const there =
      done(uploading_phase?.status) ||
      ["ready", "upload_complete"].includes(status.video_status ?? "");
    const since = this.accepted.get(video);
    if (
      !there ||
      processing_phase?.status === "in_progress" ||
      out?.status === "in_progress" ||
      (since !== undefined && this.meta.now() - since < ACCEPTED_MS)
    )
      return { state: "waiting" };
    return { state: "ready", ref: its };
  }

  /**
   * The same video id each time, and none that is out or on its way. That the id
   * gives one post however often it is finished is on no page (ADR-M23).
   */
  async publish(
    who: Who,
    ref: string,
    { texts, aiLabel }: Pick<PostItem, "texts" | "aiLabel">,
  ): Promise<void> {
    const video = videoOf(who, ref);
    if (!video) {
      await this.meta.signedIn(this.platform, who);
      throw new PlatformError(this.platform, "refused");
    }
    const status = await this.status(who, video);
    if (isPublished(status)) return;
    const { publishing_phase: out } = status;
    // On its way, or it says two things at once.
    if (out?.status === "in_progress" || out?.publish_status === "published")
      return;
    if (failed(out)) throw new PlatformError(this.platform, "refused");
    const { success } = await this.meta.graph(
      this.platform,
      who,
      "POST",
      `${who.externalId}/video_reels`,
      {
        upload_phase: "finish",
        video_id: video,
        video_state: "PUBLISHED",
        description: texts.text,
        is_ai_generated: aiLabel ? "true" : undefined,
      },
      z.object({ success: z.boolean() }),
    );
    if (!success) throw new PlatformError(this.platform, "refused");
    this.accepted.set(video, this.meta.now());
  }

  async find(who: Who, link: string): Promise<string | null> {
    const video = idIn(link);
    if (!video) {
      await this.meta.signedIn(this.platform, who);
      return null;
    }
    try {
      const { from } = await this.get(
        who,
        video,
        "from",
        z.object({ from: z.object({ id: z.string() }).optional() }),
      );
      return from?.id === who.externalId ? refOf(who.externalId, video) : null;
    } catch (error) {
      if (error instanceof MetaRefusal && error.unreadable) return null;
      throw error;
    }
  }

  async numbers(who: Who, ref: string): Promise<PostNumbers> {
    const video = videoOf(who, ref);
    if (!video) {
      await this.meta.signedIn(this.platform, who);
      throw new PlatformError(this.platform, "refused");
    }
    const { created_time } = await this.get(
      who,
      video,
      "created_time",
      z.object({ created_time: z.string().optional() }),
    );
    const its = await this.meta.graph(
      this.platform,
      who,
      "GET",
      `${video}/video_insights`,
      {
        metric: [
          "fb_reels_total_plays",
          "post_video_avg_time_watched",
          "post_video_likes_by_reaction_type",
          "post_video_social_actions",
          "post_video_retention_graph",
        ].join(","),
      },
      Insights,
    );
    const actions = insight(its, "post_video_social_actions");
    return {
      views: counted(insight(its, "fb_reels_total_plays")),
      likes: total(insight(its, "post_video_likes_by_reaction_type")),
      comments: named(actions, "comment"),
      shares: named(actions, "share"),
      saves: null,
      averageWatchMs: counted(insight(its, "post_video_avg_time_watched")),
      after3s: null,
      watching: curve(insight(its, "post_video_retention_graph")),
      final: olderThan(created_time, SETTLED_MS, this.meta.now()),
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

  private async status(who: Who, video: string): Promise<Status> {
    return (await this.get(who, video, "status", Status)).status;
  }

  /** Not readable can be a missing permission too: only the whole list proves it. */
  private async isGone(who: Who, video: string): Promise<boolean> {
    let after: string | undefined;
    for (let i = 0; i < MAX_PAGES; i += 1) {
      let page: z.infer<typeof ReelPage>;
      try {
        page = await this.meta.graph(
          this.platform,
          who,
          "GET",
          `${who.externalId}/video_reels`,
          { limit: "100", after },
          ReelPage,
        );
      } catch (error) {
        // The guide has this list, the reference says that it cannot be read.
        if (error instanceof PlatformError && error.problem === "refused")
          return false;
        throw error;
      }
      if (page.data.some((v) => v.id === video)) return false;
      after = page.paging?.next && page.paging.cursors?.after;
      if (!after) return true;
    }
    return false;
  }
}

const isPublished = ({ publishing_phase: p }: Status): boolean =>
  p?.publish_status === "published"
    ? p.status === undefined || done(p.status)
    : done(p?.status) && p?.publish_status === undefined;

const linkOf = (video: string) => `https://www.facebook.com/reel/${video}`;

/** The id in a link to a reel or a video of a Page. Short links do not hold it. */
function idIn(link: string): string | undefined {
  const url = URL.canParse(link) ? new URL(link) : undefined;
  if (!url || !/(^|\.)facebook\.com$/.test(url.hostname)) return undefined;
  return (
    /\/(?:reel|videos)\/(?:[^/]+\/)?(\d+)\/?$/.exec(url.pathname)?.[1] ??
    /^\d+$/.exec(url.searchParams.get("v") ?? "")?.[0]
  );
}

const Named = z.record(z.string(), z.unknown());

/** One number, or one for each kind of reaction. */
function total(value: unknown): number | null {
  const its = Named.safeParse(value);
  if (!its.success) return counted(value);
  let sum = 0;
  for (const n of Object.values(its.data)) sum += counted(n) ?? 0;
  return sum;
}

/** The page does not name the keys: `COMMENT` and `comments` are the same here. */
function named(value: unknown, word: string): number | null {
  const its = Named.safeParse(value).data ?? {};
  const key = Object.keys(its).find((k) => k.toLowerCase().startsWith(word));
  return key === undefined ? null : counted(its[key]);
}

/** "Percentage of times your reel was played at various timestamp segments", from 100%. */
function curve(value: unknown): number[] | null {
  const its = Named.safeParse(value);
  if (!its.success) return null;
  const points = Object.entries(its.data)
    .map(([at, n]) => [Number(at), n] as const)
    .sort(([a], [b]) => a - b)
    .map(([, n]) => n);
  if (
    points.length < 2 ||
    points.length > 400 ||
    !points.every((n) => typeof n === "number" && n >= 0)
  )
    return null;
  const all = points as number[];
  return Math.max(...all) > PERCENT_FROM ? all.map((n) => n / 100) : all;
}
