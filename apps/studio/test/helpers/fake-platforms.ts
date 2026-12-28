import { createHash, createHmac, randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

// Instagram, Facebook and YouTube as their documents describe them (ADR-M23,
// read 2026-12-28), on a local server. Nothing here calls a platform. Where the
// documents are silent, this does the worst they allow: a second
// `media_publish` or `finish` makes a second post, an error quotes the access
// and the link, a refusal does not say why, and there are fields nobody knows.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const APP = { appId: "1234567", appSecret: "made-up-app-secret" };
export const CLIENT = {
  clientId: "made-up.apps.googleusercontent.com",
  clientSecret: "made-up-client-secret",
};
export const PAGE_PERMISSIONS = [
  "instagram_basic",
  "instagram_content_publish",
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
  "instagram_manage_insights",
  "read_insights",
  "pages_manage_engagement",
  "business_management",
];

interface Snippet {
  title?: string;
  description?: string;
  categoryId?: string;
}
interface Status {
  privacyStatus?: string;
  publishAt?: string;
  license?: string;
  embeddable?: boolean;
  publicStatsViewable?: boolean;
  containsSyntheticMedia?: boolean | undefined;
}
interface Json {
  id?: string;
  snippet?: Snippet;
  status?: Status;
}
interface Call {
  method: string;
  host: string;
  path: string;
  query: URLSearchParams;
  form: URLSearchParams;
  json: Json | undefined;
  headers: IncomingMessage["headers"];
  bytes: number;
}
interface Reply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}
interface PageRow {
  id: string;
  name: string;
  tasks: string[];
  instagram: { id: string; username: string } | null;
  /** The role on it was given through Business Manager. */
  viaBusiness?: boolean;
}
interface Container {
  id: string;
  ig: string;
  caption: string;
  params: Record<string, string>;
  at: number;
  bad: boolean;
  published: boolean;
}
interface IgPost {
  id: string;
  ig: string;
  caption: string;
  at: number;
  code: string;
}
interface Reel {
  id: string;
  page: string;
  file: string | null;
  fileAt: number;
  bad: boolean;
  publishedAt: number | null;
  description: string;
  ai: boolean;
  /** It was accepted, and could not be published. */
  failed?: boolean;
}
interface Tube {
  id: string;
  channel: string;
  snippet: Snippet;
  status: Status;
  bytes: number;
  arrivedAt: number;
  /** Since when it was public, for the first time. It stays when it is hidden again. */
  publishedAt: number | null;
  bad: boolean;
  cover: number;
}

class Refuse extends Error {
  constructor(readonly reply: Reply) {
    super("refused");
  }
}
const meta = (code: number, subcode?: number, more: object = {}): Refuse =>
  new Refuse({
    status: code === 190 ? 401 : 400,
    body: {
      error: {
        message: "made up",
        type: "OAuthException",
        code,
        ...(subcode && { error_subcode: subcode }),
        fbtrace_id: "made-up",
        ...more,
      },
    },
  });
const google = (status: number, reason: string): Refuse =>
  new Refuse({
    status,
    body: {
      error: {
        code: status,
        message: reason,
        errors: [{ message: reason, domain: "youtube", reason }],
      },
    },
  });

export class FakePlatforms {
  readonly id = randomUUID();
  now = Date.UTC(2027, 0, 6, 12);
  /** Every request, in order: `POST graph.facebook.com/v27.0/1/media`. */
  readonly calls: Call[] = [];
  /** How long a film is prepared. */
  slowMs = 0;
  private faults: { match: RegExp; fault: "lose" | Reply }[] = [];
  private bad = false;
  private n = 1000;

  pages: PageRow[] = [1, 2].map((n) => ({
    id: `90${n}`,
    name: `Page ${n}`,
    tasks: ["ANALYZE", "CREATE_CONTENT"],
    instagram: { id: `80${n}`, username: `films${n}` },
  }));
  granted = new Set(PAGE_PERMISSIONS);
  /** Access to the Graph API: of a Page, or of a person. */
  readonly graphTokens = new Map<string, { page: string | null }>([
    ["page-access-1", { page: "901" }],
    ["page-access-2", { page: "902" }],
  ]);
  readonly codes = new Map<
    string,
    { redirect: string; challenge: string; scope: string; channel: string }
  >();
  containers: Container[] = [];
  igPosts: IgPost[] = [];
  reels: Reel[] = [];
  /** The reference says that this list cannot be read, the guide shows it. */
  reelsListed = true;
  skipRate: number | null = 45;

  channels = [
    { id: "UC-one", title: "Films one" },
    { id: "UC-two", title: "Films two" },
  ];
  readonly refreshTokens = new Map<string, { channel: string; scope: string }>([
    ["refresh-1", { channel: "UC-one", scope: "youtube.force-ssl numbers" }],
    ["refresh-2", { channel: "UC-two", scope: "youtube.force-ssl numbers" }],
  ]);
  private accessTokens = new Map<string, { refresh: string; until: number }>();
  sessions = new Map<
    string,
    {
      channel: string;
      body: Json & { cover?: string | null };
      bytes: number;
      there: number;
      video?: string;
    }
  >();
  tubes: Tube[] = [];
  /** Videos that a delete took away and that were ever public. It must stay 0. */
  deletedPublic = 0;
  /** Videos that were public and that a change hid. It must stay 0, too. */
  hidden = 0;
  /** How long the lists do not have a video that has just arrived. */
  listedAfterMs = 0;
  /** How many looks at a video still show the hour that a change has just removed. */
  oldHourLooks = 0;
  private readonly oldHours = new Map<string, { hour: string; left: number }>();
  /** What Google says of the lasting access: at a sign-in, and at a renewal. */
  accessEnds: { signIn?: unknown; renewal?: unknown } = {};
  /** Bytes only with an `Authorization`, as in the examples of "Resumable Uploads". */
  bytesNeedAccess = false;

  // What a test tells it.

  next(match: RegExp, fault: "lose" | Reply): void {
    this.faults.push({ match, fault });
  }
  badFilm(): void {
    this.bad = true;
  }
  wait(ms: number): void {
    this.now += ms;
  }
  endAccessTokens(): void {
    this.accessTokens.clear();
  }
  isPublic(v: Tube): boolean {
    const { privacyStatus, publishAt } = v.status;
    if (
      privacyStatus === "private" &&
      publishAt &&
      Date.parse(publishAt) <= this.now
    ) {
      v.publishedAt ??= Date.parse(publishAt);
      v.status.privacyStatus = "public";
      delete v.status.publishAt;
    }
    const isOut = v.status.privacyStatus === "public";
    if (isOut) v.publishedAt ??= this.now;
    return isOut;
  }
  get publicTubes(): Tube[] {
    return this.tubes.filter((v) => this.isPublic(v));
  }
  made(match: RegExp): Call[] {
    return this.calls.filter((c) =>
      match.test(`${c.method} ${c.host}${c.path}`),
    );
  }

  /** The owner in the window of the company: where it sends them back to. */
  allow(
    address: string,
    { scope, channel = "UC-one" }: { scope?: string; channel?: string } = {},
  ): URL {
    const url = new URL(address);
    const q = url.searchParams;
    const redirect = q.get("redirect_uri")!;
    const code = `code-${(this.n += 1)}`;
    this.codes.set(code, {
      redirect,
      challenge: q.get("code_challenge") ?? "",
      scope: scope ?? q.get("scope") ?? "",
      channel,
    });
    const back = new URL(redirect);
    back.searchParams.set("state", q.get("state")!);
    back.searchParams.set("code", code);
    return back;
  }

  handle(call: Call): Reply | "lose" {
    this.calls.push(call);
    const line = `${call.method} ${call.host}${call.path}?${call.query}&${call.form}`;
    const at = this.faults.findIndex((f) => f.match.test(line));
    const [told] = at < 0 ? [] : this.faults.splice(at, 1);
    if (told && told.fault !== "lose") return told.fault;
    let reply: Reply;
    try {
      reply = this.route(call);
    } catch (error) {
      if (!(error instanceof Refuse)) throw error;
      reply = error.reply;
      const said = reply.body as
        { error?: string | { message?: string } } | undefined;
      // The real ones quote what they were sent.
      if (typeof said?.error === "object")
        said.error.message = `${call.headers.authorization} ${call.form.get("video_url")} ${call.headers.file_url}`;
    }
    return told ? "lose" : reply;
  }

  private route(c: Call): Reply {
    switch (c.host) {
      case "graph.facebook.com":
        return this.graph(c);
      case "rupload.facebook.com":
        return this.rupload(c);
      case "oauth2.googleapis.com":
        return this.googleToken(c);
      case "www.googleapis.com":
        return c.path.startsWith("/upload/") ? this.ytUpload(c) : this.yt(c);
      case "youtubeanalytics.googleapis.com":
        return this.reports(c);
      default:
        throw new Error(`nobody is called there: ${c.host}`);
    }
  }

  // The Graph API.

  private newId(): string {
    return String((this.n += 1));
  }

  private graph(c: Call): Reply {
    const [version, id = "", edge = ""] = c.path.slice(1).split("/");
    if (version !== "v27.0") throw meta(2635);
    const p = c.method === "GET" ? c.query : c.form;
    if (id === "oauth") return this.metaToken(p);
    if (c.query.has("access_token")) throw new Error("access in an address");
    const token =
      /^Bearer (.+)$/.exec(c.headers.authorization ?? "")?.[1] ?? "";
    const its = this.graphTokens.get(token);
    if (!its) throw meta(190, 463);
    const time = p.get("appsecret_time") ?? "";
    const proof = createHmac("sha256", APP.appSecret)
      .update(`${token}|${time}`)
      .digest("hex");
    if (
      p.get("appsecret_proof") !== proof ||
      Math.abs(this.now / 1000 - Number(time)) > 300
    )
      throw meta(100);
    if (id === "me") return this.me(its.page, edge, p);
    const page = this.pages.find((x) => x.id === its.page);
    if (!page) throw meta(100, 33);
    const need = (...names: string[]) => {
      if (names.some((n) => !this.granted.has(n))) throw meta(10);
      // "If the app user was granted a role via the Business Manager on the
      // Page …, your app will also need one of: ads_management, ads_read."
      if (
        names.includes("instagram_content_publish") &&
        page.viaBusiness &&
        !["ads_management", "ads_read"].some((n) => this.granted.has(n))
      )
        throw meta(10);
    };
    const fields = (all: object): Reply => {
      const want = (p.get("fields") ?? "id").split(/,(?![^{]*\})/);
      return {
        body: {
          ...Object.fromEntries(
            Object.entries(all).filter(([k]) =>
              want.some((w) => w.split("{")[0] === k),
            ),
          ),
          id,
          something_new: { nobody: "knows" },
        },
      };
    };
    if (id === page.instagram?.id)
      return this.igUser(c, page, edge, p, need, fields);
    if (id === page.id) {
      if (edge === "video_reels") return this.videoReels(c, page, p, need);
      if (edge === "")
        return fields({
          name: page.name,
          followers_count: 321,
          picture: { data: { url: "https://pictures.example/page.jpg" } },
        });
    }
    const box = this.containers.find(
      (x) => x.id === id && x.ig === page.instagram?.id,
    );
    if (box) {
      need("instagram_basic");
      return fields(this.statusOf(box));
    }
    const post = this.igPosts.find(
      (x) => x.id === id && x.ig === page.instagram?.id,
    );
    if (post)
      return edge === "insights"
        ? this.igInsights(post, p, need)
        : fields(this.igMedia(post));
    const reel = this.reels.find((x) => x.id === id && x.page === page.id);
    if (reel) {
      if (edge === "video_insights") return this.reelInsights(reel, p, need);
      return fields({
        status: this.reelStatus(reel),
        from: { id: page.id, name: page.name },
        created_time: iso(reel.publishedAt ?? reel.fileAt),
      });
    }
    // "Object does not exist, cannot be loaded due to missing permissions, …"
    throw meta(100, 33);
  }

  private me(page: string | null, edge: string, p: URLSearchParams): Reply {
    if (edge === "") return { body: { id: page ?? "777" } };
    if (page) throw meta(100);
    if (edge === "permissions")
      return {
        body: {
          data: PAGE_PERMISSIONS.map((permission) => ({
            permission,
            status: this.granted.has(permission) ? "granted" : "declined",
          })),
        },
      };
    if (edge !== "accounts") throw meta(100);
    // One on each answer, whatever was asked for: the rest is on the next.
    const at = Number(p.get("after") ?? 0);
    // Version 17: a Page of a business is left out, without a word.
    const pages = this.pages.filter(
      (x) => !x.viaBusiness || this.granted.has("business_management"),
    );
    const row = pages[at];
    return {
      body: {
        data: row
          ? [
              {
                id: row.id,
                name: row.name,
                access_token: `page-access-${row.id.at(-1)}`,
                category: "Film",
                tasks: row.tasks,
                ...(row.instagram && {
                  instagram_business_account: row.instagram,
                }),
              },
            ]
          : [],
        paging: {
          cursors: { before: String(at), after: String(at + 1) },
          ...(at + 1 < pages.length && {
            next: "https://graph.facebook.com/next",
          }),
        },
      },
    };
  }

  private metaToken(p: URLSearchParams): Reply {
    if (
      p.get("client_id") !== APP.appId ||
      p.get("client_secret") !== APP.appSecret
    )
      throw meta(101);
    if (p.get("grant_type") === "fb_exchange_token") {
      if (p.get("fb_exchange_token") !== "person-short") throw meta(190);
      this.graphTokens.set("person-long", { page: null });
      return {
        body: {
          access_token: "person-long",
          token_type: "bearer",
          expires_in: 5183944,
        },
      };
    }
    const its = this.codes.get(p.get("code") ?? "");
    // "This authorization code has been used."
    if (!its || its.redirect !== p.get("redirect_uri")) throw meta(100, 36009);
    this.codes.delete(p.get("code")!);
    return {
      body: {
        access_token: "person-short",
        token_type: "bearer",
        expires_in: 5400,
      },
    };
  }

  private igUser(
    c: Call,
    page: PageRow,
    edge: string,
    p: URLSearchParams,
    need: (...n: string[]) => void,
    fields: (all: object) => Reply,
  ): Reply {
    const ig = page.instagram!.id;
    need("instagram_basic");
    if (edge === "")
      return fields({
        username: page.instagram!.username,
        followers_count: 1234,
        profile_picture_url: "https://pictures.example/ig.jpg",
      });
    if (edge === "media" && c.method === "GET") {
      const since = Number(p.get("since") ?? 0) * 1000;
      const all = this.igPosts
        .filter((x) => x.ig === ig && x.at >= since)
        .toReversed();
      const at = Number(p.get("after") ?? 0);
      const size = 2;
      return {
        body: {
          data: all.slice(at, at + size).map((x) => this.igMedia(x)),
          paging: {
            cursors: { after: String(at + size) },
            ...(at + size < all.length && {
              next: "https://graph.facebook.com/next",
            }),
          },
        },
      };
    }
    need("instagram_content_publish");
    if (edge === "media") {
      const caption = p.get("caption") ?? "";
      if (p.get("media_type") !== "REELS") throw meta(100, 2207023);
      if (!p.get("video_url")?.startsWith("https://"))
        throw meta(9004, 2207052);
      if (caption.length > 2200) throw meta(36004, 2207010);
      if (caption.split("#").length > 31) throw meta(100, 2207040);
      const box = {
        id: this.newId(),
        ig,
        caption,
        params: Object.fromEntries(p),
        at: this.now,
        bad: this.takeBad(),
        published: false,
      };
      this.containers.push(box);
      return { body: { id: box.id, something_new: true } };
    }
    if (edge === "media_publish") {
      const box = this.containers.find(
        (x) => x.id === p.get("creation_id") && x.ig === ig,
      );
      if (!box) throw meta(24, 2207006);
      const { status_code } = this.statusOf(box);
      // What a second one of a published container does, no page says.
      if (status_code !== "FINISHED" && status_code !== "PUBLISHED")
        throw meta(9007, 2207027);
      box.published = true;
      const id = this.newId();
      this.igPosts.push({
        id,
        ig,
        // "Captions don't include the @ symbol unless …"
        caption: box.caption.replaceAll("@", ""),
        at: this.now,
        code: `Reel_${id}`,
      });
      return { body: { id } };
    }
    throw meta(100);
  }

  private statusOf(box: Container) {
    if (box.published) return { status_code: "PUBLISHED", status: "Published" };
    if (this.now - box.at >= DAY)
      return { status_code: "EXPIRED", status: "Expired" };
    if (this.now - box.at < this.slowMs)
      return { status_code: "IN_PROGRESS", status: "In Progress" };
    return box.bad
      ? { status_code: "ERROR", status: "Error: 2207026 unsupported format" }
      : { status_code: "FINISHED", status: "Finished" };
  }

  private igMedia(x: IgPost) {
    return {
      id: x.id,
      caption: x.caption,
      permalink: `https://www.instagram.com/reel/${x.code}/`,
      shortcode: x.code,
      timestamp: iso(x.at),
      media_product_type: "REELS",
    };
  }

  private igInsights(
    post: IgPost,
    p: URLSearchParams,
    need: (...n: string[]) => void,
  ): Reply {
    need("instagram_manage_insights");
    const has: Record<string, number | null> = {
      views: 5000,
      likes: 200,
      comments: 12,
      shares: 30,
      saved: 40,
      ig_reels_avg_watch_time: 21_500,
      reels_skip_rate: this.skipRate,
    };
    const names = (p.get("metric") ?? "").split(",");
    if (names.some((n) => has[n] === undefined || has[n] === null))
      throw meta(100);
    // "Empty data set": not there yet.
    const early = this.now - post.at < HOUR;
    return {
      body: {
        data: early
          ? []
          : names.map((name) => ({
              name,
              period: "lifetime",
              values: [{ value: has[name] }],
              title: "made up",
              id: `${post.id}/insights/${name}/lifetime`,
            })),
      },
    };
  }

  private videoReels(
    c: Call,
    page: PageRow,
    p: URLSearchParams,
    need: (...n: string[]) => void,
  ): Reply {
    need("pages_show_list", "pages_read_engagement");
    if (c.method === "GET") {
      if (!this.reelsListed) throw meta(100);
      return {
        body: {
          data: this.reels
            .filter((x) => x.page === page.id && x.publishedAt !== null)
            .map((x) => ({ id: x.id, updated_time: iso(x.fileAt) })),
          paging: { cursors: { after: "x" } },
        },
      };
    }
    need("pages_manage_posts");
    if (!page.tasks.includes("CREATE_CONTENT")) throw meta(200);
    if (p.get("upload_phase") === "start") {
      const id = this.newId();
      this.reels.push({
        id,
        page: page.id,
        file: null,
        fileAt: this.now,
        bad: this.takeBad(),
        publishedAt: null,
        description: "",
        ai: false,
      });
      return {
        body: {
          video_id: id,
          upload_url: `https://rupload.facebook.com/video-upload/v27.0/${id}`,
        },
      };
    }
    const reel = this.reels.find(
      (x) => x.id === p.get("video_id") && x.page === page.id,
    );
    if (!reel || p.get("upload_phase") !== "finish") throw meta(100);
    if (reel.file === null) throw meta(6000, 1363130);
    if (p.get("video_state") !== "PUBLISHED") throw meta(100);
    // What a second one does, no page says.
    if (reel.publishedAt !== null)
      this.reels.push({ ...reel, id: this.newId() });
    reel.publishedAt = this.now;
    reel.description = p.get("description") ?? "";
    reel.ai = p.get("is_ai_generated") === "true";
    return { body: { success: true, post_id: `p${reel.id}` } };
  }

  private rupload(c: Call): Reply {
    const reel = this.reels.find((x) => c.path.endsWith(`/${x.id}`));
    const token = /^OAuth (.+)$/.exec(c.headers.authorization ?? "")?.[1] ?? "";
    if (!reel || this.graphTokens.get(token)?.page !== reel.page)
      return { status: 401, body: { debug_info: { retriable: false } } };
    const file = c.headers.file_url;
    if (typeof file !== "string" || !file.startsWith("https://"))
      return {
        status: 400,
        body: { debug_info: { type: "ParameterError", message: file } },
      };
    reel.file = file;
    reel.fileAt = this.now;
    return { body: { success: true } };
  }

  private reelStatus(reel: Reel) {
    const there = reel.file !== null;
    const slow = this.now - reel.fileAt < this.slowMs;
    const phase = (status: string, more: object = {}) => ({ status, ...more });
    return {
      video_status: !there
        ? "uploading"
        : slow
          ? "processing"
          : reel.bad
            ? "error"
            : "ready",
      uploading_phase: phase(there ? "complete" : "not_started"),
      processing_phase: !there
        ? phase("not_started")
        : slow
          ? phase("in_progress")
          : reel.bad
            ? phase("error", { error: { message: "Resolution too low" } })
            : phase("complete"),
      publishing_phase:
        reel.publishedAt === null
          ? reel.failed
            ? phase("completed", { publish_status: "error" })
            : phase("not_started")
          : phase("completed", {
              publish_status: "published",
              publish_time: iso(reel.publishedAt),
            }),
    };
  }

  private reelInsights(
    reel: Reel,
    p: URLSearchParams,
    need: (...n: string[]) => void,
  ): Reply {
    need("read_insights");
    const has: Record<string, unknown> = {
      fb_reels_total_plays: 900,
      post_video_avg_time_watched: 18_250,
      post_video_likes_by_reaction_type: {
        REACTION_LIKE: 20,
        REACTION_LOVE: 5,
      },
      post_video_social_actions: { COMMENT: 3, SHARE: 4 },
      post_video_retention_graph: { "0": 1, "2": 0.6, "10": 0.4, "4": 0.5 },
    };
    return {
      body: {
        data: (p.get("metric") ?? "")
          .split(",")
          .filter((name) => name in has)
          .map((name) => ({
            name,
            period: "lifetime",
            values: [{ value: has[name] }],
            id: `${reel.id}/video_insights/${name}/lifetime`,
          })),
      },
    };
  }

  // Google and YouTube.

  private googleToken(c: Call): Reply {
    const p = c.form;
    const no = (error: string) => new Refuse({ status: 400, body: { error } });
    if (
      p.get("client_id") !== CLIENT.clientId ||
      p.get("client_secret") !== CLIENT.clientSecret
    )
      throw no("invalid_client");
    let refresh = p.get("refresh_token") ?? "";
    let given: object = {};
    if (p.get("grant_type") === "authorization_code") {
      const its = this.codes.get(p.get("code") ?? "");
      this.codes.delete(p.get("code") ?? "");
      const challenge = createHash("sha256")
        .update(p.get("code_verifier") ?? "")
        .digest("base64url");
      if (
        !its ||
        its.redirect !== p.get("redirect_uri") ||
        its.challenge !== challenge
      )
        throw no("invalid_grant");
      refresh = `refresh-${its.channel}`;
      this.refreshTokens.set(refresh, {
        channel: its.channel,
        scope: its.scope,
      });
      given = { refresh_token: refresh, refresh_token_expires_in: 0 };
    }
    const ends =
      this.accessEnds[
        p.get("grant_type") === "authorization_code" ? "signIn" : "renewal"
      ];
    if (ends !== undefined)
      given = { ...given, refresh_token_expires_in: ends };
    const its = this.refreshTokens.get(refresh);
    if (!its) throw no("invalid_grant");
    const token = `access-${(this.n += 1)}`;
    this.accessTokens.set(token, { refresh, until: this.now + HOUR });
    return {
      body: {
        access_token: token,
        expires_in: 3599,
        token_type: "Bearer",
        scope: its.scope,
        ...given,
      },
    };
  }

  private signedIn(c: Call): { channel: string; scope: string } {
    const token =
      /^Bearer (.+)$/.exec(c.headers.authorization ?? "")?.[1] ?? "";
    const kept = this.accessTokens.get(token);
    const its = kept && this.refreshTokens.get(kept.refresh);
    if (!kept || !its || kept.until <= this.now) throw google(401, "authError");
    return its;
  }

  private takeBad(): boolean {
    const { bad } = this;
    this.bad = false;
    return bad;
  }

  private checkSnippet(s: Snippet | undefined): void {
    const title = s?.title ?? "";
    if (!title || title.length > 100 || /[<>]/.test(title))
      throw google(400, "invalidTitle");
    const text = s?.description ?? "";
    if (text.length > 5000 || /[<>]/.test(text))
      throw google(400, "invalidDescription");
  }

  private ytUpload(c: Call): Reply {
    const session = c.query.get("upload_id");
    if (!session) {
      const { channel, scope } = this.signedIn(c);
      if (!scope.includes("youtube.force-ssl"))
        throw google(403, "insufficientPermissions");
      const bytes = Number(c.headers["x-upload-content-length"]);
      const cover = c.path.endsWith("/thumbnails/set");
      if (cover) {
        const v = this.tubes.find((x) => x.id === c.query.get("videoId"));
        if (!v) throw google(404, "videoNotFound");
        if (v.channel !== channel) throw google(403, "forbidden");
      } else this.checkSnippet(c.json?.snippet);
      const id = `up${(this.n += 1)}`;
      this.sessions.set(id, {
        channel,
        body: cover ? { cover: c.query.get("videoId") } : (c.json ?? {}),
        bytes,
        there: 0,
      });
      return {
        headers: {
          location: `https://www.googleapis.com${c.path}?uploadType=resumable&upload_id=${id}`,
        },
      };
    }
    const s = this.sessions.get(session);
    if (this.bytesNeedAccess) this.signedIn(c);
    if (!s) return { status: 404, body: "Not Found" };
    if (c.bytes > 0) s.there += c.bytes;
    if (s.there < s.bytes)
      return {
        status: 308,
        ...(s.there > 0 && { headers: { range: `bytes=0-${s.there - 1}` } }),
      };
    if (s.body.cover) {
      this.tubes.find((x) => x.id === s.body.cover)!.cover += 1;
      return { body: { kind: "youtube#thumbnailSetResponse" } };
    }
    if (!s.video) {
      s.video = `vid_${(this.n += 1)}`;
      this.tubes.push({
        id: s.video,
        channel: s.channel,
        snippet: { categoryId: "22", ...s.body.snippet },
        status: {
          // "The default value is public."
          privacyStatus: "public",
          license: "youtube",
          embeddable: true,
          publicStatsViewable: true,
          ...s.body.status,
        },
        bytes: s.there,
        arrivedAt: this.now,
        publishedAt: null,
        bad: this.takeBad(),
        cover: 0,
      });
    }
    const v = this.tubes.find((x) => x.id === s.video);
    // Deleted since: the session still tells what it became.
    if (!v) return { body: { kind: "youtube#video", id: s.video } };
    return { body: this.resource(v, ["snippet", "status"]) };
  }

  /** The real one was seen to do this, in #374. */
  private behind(v: Tube, its: ReturnType<FakePlatforms["resource"]>) {
    const old = this.oldHours.get(v.id);
    const { status } = its as { status?: Status };
    if (!old || old.left <= 0 || status?.privacyStatus !== "private")
      return its;
    old.left -= 1;
    return { ...its, status: { ...status, publishAt: old.hour } };
  }

  private resource(v: Tube, parts: string[]) {
    this.isPublic(v);
    const slow = this.now - v.arrivedAt < this.slowMs;
    // "containsSyntheticMedia" is not in the answers of `videos.list`.
    const status: Status = { ...v.status };
    delete status.containsSyntheticMedia;
    const all: Record<string, object> = {
      snippet: {
        ...v.snippet,
        channelId: v.channel,
        // "If a video has never been published, … the creation or upload time."
        publishedAt: iso(v.publishedAt ?? v.arrivedAt),
      },
      status: {
        ...status,
        uploadStatus: slow ? "uploaded" : v.bad ? "rejected" : "processed",
        ...(v.bad && !slow && { rejectionReason: "length" }),
      },
      statistics: { viewCount: "700", likeCount: "21", favoriteCount: "0" },
      processingDetails: {
        processingStatus: slow ? "processing" : v.bad ? "failed" : "succeeded",
      },
    };
    return {
      kind: "youtube#video",
      etag: "made-up",
      id: v.id,
      ...Object.fromEntries(parts.map((p) => [p, all[p]])),
    };
  }

  private yt(c: Call): Reply {
    const { channel, scope } = this.signedIn(c);
    const parts = (c.query.get("part") ?? "").split(",");
    if (c.path === "/youtube/v3/channels") {
      const its = this.channels.find((x) => x.id === channel);
      return {
        body: {
          kind: "youtube#channelListResponse",
          pageInfo: { totalResults: its ? 1 : 0 },
          ...(its && {
            items: [
              {
                id: its.id,
                snippet: {
                  title: its.title,
                  thumbnails: {
                    high: { url: "https://pictures.example/yt.jpg" },
                  },
                },
                statistics: { subscriberCount: "4560" },
              },
            ],
          }),
        },
      };
    }
    if (c.path !== "/youtube/v3/videos") throw google(404, "notFound");
    const id = c.method === "PUT" ? c.json?.id : c.query.get("id");
    const v = this.tubes.find((x) => x.id === id);
    if (c.method === "GET") {
      const seen =
        v &&
        this.now - v.arrivedAt >= this.listedAfterMs &&
        (v.channel === channel || this.isPublic(v));
      if (seen && v.channel !== channel && parts.includes("processingDetails"))
        throw google(403, "forbidden");
      return {
        body: {
          kind: "youtube#videoListResponse",
          items: seen ? [this.behind(v, this.resource(v, parts))] : [],
        },
      };
    }
    if (!scope.includes("youtube.force-ssl"))
      throw google(403, "insufficientPermissions");
    if (!v) throw google(404, "videoNotFound");
    if (v.channel !== channel) throw google(403, "forbidden");
    const isOut = this.isPublic(v);
    if (c.method === "DELETE") {
      if (v.publishedAt !== null) this.deletedPublic += 1;
      this.tubes = this.tubes.filter((x) => x !== v);
      return { status: 204 };
    }
    if (parts.includes("snippet")) {
      this.checkSnippet(c.json?.snippet);
      if (!c.json?.snippet?.categoryId) throw google(400, "invalidCategoryId");
      // What is left out is cleared.
      v.snippet = { ...c.json.snippet };
    }
    if (parts.includes("status")) {
      const status = c.json?.status ?? {};
      const { publishAt } = status;
      const privacy = status.privacyStatus ?? v.status.privacyStatus;
      if (publishAt && (privacy !== "private" || isOut))
        throw google(400, "invalidPublishAt");
      const { publishAt: old } = v.status;
      if (old && !publishAt)
        this.oldHours.set(v.id, { hour: old, left: this.oldHourLooks });
      if (publishAt) this.oldHours.delete(v.id);
      v.status = {
        embeddable: false,
        publicStatsViewable: false,
        license: "youtube",
        containsSyntheticMedia: v.status.containsSyntheticMedia,
        ...status,
        privacyStatus: privacy,
      };
      if (isOut && privacy !== "public") this.hidden += 1;
      this.isPublic(v);
    }
    return { body: this.resource(v, parts) };
  }

  private reports(c: Call): Reply {
    const { scope } = this.signedIn(c);
    if (!/analytics|numbers/.test(scope))
      throw google(403, "insufficientPermissions");
    const video = /^video==(.+)$/.exec(c.query.get("filters") ?? "")?.[1];
    const v = this.tubes.find((x) => x.id === video);
    const columnHeaders = [{ name: "made up" }];
    // "If no data is available for the given query, the rows element will be omitted."
    if (!v || this.now - v.arrivedAt < 2 * DAY)
      return { body: { kind: "x", columnHeaders } };
    return {
      body: {
        kind: "youtubeAnalytics#resultTable",
        columnHeaders,
        rows:
          c.query.get("dimensions") === "elapsedVideoTimeRatio"
            ? [
                [0.02, 0.9],
                [0.01, 1.2],
                [1, 0.4],
              ]
            : [[17, 6]],
      },
    };
  }
}

const iso = (at: number) =>
  new Date(at).toISOString().replace(".000Z", "+0000");

const HOSTS = new Set([
  "graph.facebook.com",
  "rupload.facebook.com",
  "oauth2.googleapis.com",
  "www.googleapis.com",
  "youtubeanalytics.googleapis.com",
]);

/** One server for a test file; each test has a world of its own. */
export class FakeServer {
  private readonly worlds = new Map<string, FakePlatforms>();
  private server: Server | undefined;
  private port = 0;

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.serve(req, res));
    await new Promise<void>((done) => {
      this.server!.listen(0, "127.0.0.1", done);
    });
    this.port = (this.server.address() as AddressInfo).port;
  }
  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise((done) => this.server?.close(done));
  }

  world(): FakePlatforms {
    const world = new FakePlatforms();
    this.worlds.set(world.id, world);
    return world;
  }

  /** The real addresses lead here; any other one is an error. */
  fetch(world: FakePlatforms): typeof fetch {
    return async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.protocol !== "https:" || !HOSTS.has(url.hostname))
        throw new Error("a call to somewhere else");
      return fetch(
        `http://127.0.0.1:${this.port}${url.pathname}${url.search}`,
        {
          ...init,
          headers: {
            ...(init?.headers as Record<string, string>),
            "x-fake-host": url.hostname,
            "x-fake-world": world.id,
          },
        },
      );
    };
  }

  private async serve(req: IncomingMessage, res: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url!, "http://fake");
    const type = req.headers["content-type"] ?? "";
    const reply = this.worlds.get(String(req.headers["x-fake-world"]))!.handle({
      method: req.method!,
      host: String(req.headers["x-fake-host"]),
      path: url.pathname,
      query: url.searchParams,
      form: new URLSearchParams(
        type.includes("urlencoded") ? body.toString() : "",
      ),
      json: type.includes("json") ? JSON.parse(body.toString()) : undefined,
      headers: req.headers,
      bytes: body.length,
    });
    if (reply === "lose") {
      req.socket.destroy();
      return;
    }
    const { status = 200, headers = {}, body: answer } = reply;
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(
      answer === undefined || status === 204
        ? undefined
        : typeof answer === "string"
          ? answer
          : JSON.stringify(answer),
    );
  }
}
