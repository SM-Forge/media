import { createHash } from "node:crypto";
import {
  PLATFORM_CAN,
  type PlatformProblem,
  type PostNumbers,
} from "@media/schema";
import { z } from "zod";
import {
  CALL_MS,
  PlatformError,
  type PlatformPart,
  type PostItem,
  type PostLook,
  type SignIn,
  type SignInChoice,
  type Started,
  type Who,
} from "../platform.js";
import {
  counted,
  isOk,
  read,
  request,
  retryAt,
  type Answer,
  type Fetch,
  type Request,
} from "./http.js";
import { olderThan } from "./meta.js";

// YouTube (developers.google.com, read 2026-12-28): the reference of the
// YouTube Data API v3 (videos, channels, thumbnails, errors), its guide
// "Resumable Uploads", "Reports: Query" of the YouTube Analytics API, and
// "OAuth 2.0 for Mobile & Desktop Apps" of Google Identity.

const HOST = "https://www.googleapis.com";
const DATA = `${HOST}/youtube/v3`;
const UPLOAD = `${HOST}/upload/youtube/v3`;
const REPORTS = "https://youtubeanalytics.googleapis.com/v2/reports";
const TOKEN = "https://oauth2.googleapis.com/token";
const CONSENT = "https://accounts.google.com/o/oauth2/v2/auth";
const SCOPE = "https://www.googleapis.com/auth/";
/** Upload, change, take back, cover, profile: the smallest one that `videos.delete` takes too. */
const NEEDS = `${SCOPE}youtube.force-ssl`;
/** For the watch times alone. "Reports: Query" wants both. */
const NUMBERS = [`${SCOPE}yt-analytics.readonly`, `${SCOPE}youtube.readonly`];

const SECOND = 1000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** An hour this near may come while a call is on its way: longer than any call may last. */
const NEAR_MS = CALL_MS + 30 * SECOND;
/** How long a video may still show the hour that was removed. No page says it; a minute was enough. */
const SHOWN_MS = 2 * 60 * SECOND;
/** With its old hour this near the owner is told at once: they need the time to act. */
const TELL_MS = 3 * 60 * SECOND;
/** A video that just arrived may not be in the lists yet. No page says how long that takes. */
const LISTED_MS = 10 * 60 * SECOND;
/** The reports are days behind; no page says how many. */
const SETTLED_MS = 3 * DAY;

export interface GoogleKeys {
  clientId: string;
  clientSecret: string;
}

const Video = z.object({
  id: z.string().min(1),
  snippet: z.object({
    channelId: z.string(),
    categoryId: z.string().optional(),
    publishedAt: z.string().optional(),
    tags: z.array(z.string()).optional(),
    defaultAudioLanguage: z.string().optional(),
  }),
  status: z.object({
    uploadStatus: z.string().optional(),
    privacyStatus: z.string(),
    publishAt: z.string().optional(),
    license: z.string().optional(),
    embeddable: z.boolean().optional(),
    publicStatsViewable: z.boolean().optional(),
  }),
  statistics: z
    .object({
      viewCount: z.unknown().optional(),
      likeCount: z.unknown().optional(),
      commentCount: z.unknown().optional(),
    })
    .partial()
    .optional(),
});
type Video = z.infer<typeof Video>;
const Channel = z.object({
  id: z.string().min(1),
  snippet: z.object({
    title: z.string(),
    thumbnails: z
      .record(z.string(), z.object({ url: z.string().optional() }))
      .optional(),
  }),
  statistics: z
    .object({ subscriberCount: z.unknown().optional() })
    .partial()
    .optional(),
});
const Report = z.object({
  rows: z.array(z.array(z.union([z.string(), z.number()]))).optional(),
});
const Failure = z.object({
  error: z.object({
    errors: z.array(z.object({ reason: z.string().optional() })).optional(),
    status: z.string().optional(),
  }),
});

/** "YouTube Data API - Errors": the reasons, not the words. */
const BY_REASON: Record<string, PlatformProblem> = {
  authError: "sign_in",
  expired: "sign_in",
  required: "sign_in",
  authorizationRequired: "sign_in",
  // The owner did not allow it: a new sign-in asks again.
  insufficientPermissions: "sign_in",
  youtubeSignupRequired: "account_refused",
  channelClosed: "account_refused",
  channelSuspended: "account_refused",
  authenticatedUserAccountClosed: "account_refused",
  authenticatedUserAccountSuspended: "account_refused",
  authenticatedUserNotChannel: "account_refused",
  quotaExceeded: "limit",
  dailyLimitExceeded: "limit",
  uploadLimitExceeded: "limit",
  uploadRateLimitExceeded: "limit",
  rateLimitExceeded: "limit",
  userRequestsExceedRateLimit: "limit",
  invalidTitle: "text_refused",
  invalidDescription: "text_refused",
  invalidTags: "text_refused",
  // "The request conflicts with another one": what became of it is not said.
  conflict: "no_answer",
  backendError: "no_answer",
  internalError: "no_answer",
};
/** Those that end with the day. */
const FOR_TODAY = new Set([
  "quotaExceeded",
  "dailyLimitExceeded",
  "uploadLimitExceeded",
  "uploadRateLimitExceeded",
]);

const reasonOf = ({ body }: Answer): string => {
  const its = Failure.safeParse(body).data?.error;
  return its?.errors?.[0]?.reason ?? "";
};

/** "Daily quotas reset at midnight Pacific Time (PT)." A clock change moves this by an hour. */
export function nextQuotaDay(now: number): Date {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/Los_Angeles",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  const passed =
    ((part("hour") * 60 + part("minute")) * 60 + part("second")) * SECOND;
  return new Date(now + DAY - passed + 60 * SECOND);
}

/** For a reason that is not in the list. */
function problemOfStatus(status: number): PlatformProblem {
  if (status === 401) return "sign_in";
  if (status === 429) return "limit";
  return status >= 500 || status === 409 ? "no_answer" : "refused";
}

function refusalOf(answer: Answer, now: number): PlatformError {
  const reason = reasonOf(answer);
  const problem = BY_REASON[reason] ?? problemOfStatus(answer.status);
  let until: Date | null = null;
  if (FOR_TODAY.has(reason)) until = nextQuotaDay(now);
  else if (problem === "limit") until = retryAt(answer, now, HOUR / 4);
  return new PlatformError("youtube_shorts", problem, until);
}

/** The two calls to Google's own sign-in, and nothing else, know the app's secret. */
class Google {
  readonly #keys: GoogleKeys;
  constructor(
    keys: GoogleKeys,
    private readonly fetchImpl: Fetch,
  ) {
    this.#keys = keys;
  }
  get clientId(): string {
    return this.#keys.clientId;
  }

  async token(params: Record<string, string>, signal?: AbortSignal) {
    const answer = await request(this.fetchImpl, "youtube_shorts", {
      method: "POST",
      url: TOKEN,
      body: new URLSearchParams({
        client_id: this.#keys.clientId,
        client_secret: this.#keys.clientSecret,
        ...params,
      }),
      signal,
    });
    // `invalid_grant`: the code was used, or the access was taken back. Any
    // other refusal is about the app, and a new sign-in is what shows it.
    if (answer.status >= 400 && answer.status < 500 && answer.status !== 429)
      throw new PlatformError("youtube_shorts", "sign_in");
    if (!isOk(answer)) throw new PlatformError("youtube_shorts", "no_answer");
    return read(
      "youtube_shorts",
      z.object({
        access_token: z.string().min(1),
        expires_in: z.number(),
        refresh_token: z.string().min(1).optional(),
        scope: z.string().optional(),
        // In seconds. Documented for access the owner gives for a time only; not
        // whether an app in "Testing", or a renewal, names it. An odd one says nothing.
        refresh_token_expires_in: z
          .number()
          .positive()
          .max(10 * 365 * 24 * 3600)
          .optional()
          .catch(undefined),
      }),
      answer.body,
    );
  }
}

/** When the lasting access ends; undefined: Google named no end. */
const endOf = (
  {
    refresh_token_expires_in: s,
  }: { refresh_token_expires_in?: number | undefined },
  now: number,
): Date | undefined =>
  s === undefined ? undefined : new Date(now + s * SECOND);

/** The calls to the API, each with an access of an hour that is kept in memory. */
class Client {
  /** By a hash: the lasting secret is not kept here. */
  private readonly tokens = new Map<
    string,
    { token: string; until: number; endsAt: Date | undefined }
  >();

  constructor(
    readonly google: Google,
    private readonly fetchImpl: Fetch,
    readonly now: () => number,
  ) {}

  async token({ secret, signal }: Pick<Who, "secret" | "signal">) {
    const key = createHash("sha256").update(secret).digest("hex");
    const kept = this.tokens.get(key);
    if (kept && kept.until > this.now())
      return { key, token: kept.token, endsAt: kept.endsAt };
    const its = await this.google.token(
      { grant_type: "refresh_token", refresh_token: secret },
      signal,
    );
    const token = its.access_token;
    const endsAt = endOf(its, this.now());
    this.tokens.set(key, {
      token,
      until: this.now() + (its.expires_in - 60) * SECOND,
      endsAt,
    });
    return { key, token, endsAt };
  }

  /** Any answer. An access that just ended is renewed once: a 401 did nothing. */
  async ask(
    who: Pick<Who, "secret" | "signal">,
    its: Request,
  ): Promise<Answer> {
    for (let first = true; ; first = false) {
      const { key, token } = await this.token(who);
      const answer = await request(this.fetchImpl, "youtube_shorts", {
        ...its,
        headers: { ...its.headers, authorization: `Bearer ${token}` },
        signal: who.signal,
      });
      if (answer.status !== 401 || !first) return answer;
      this.tokens.delete(key);
    }
  }

  async json<T extends z.ZodType>(
    who: Pick<Who, "secret" | "signal">,
    url: string,
    params: Record<string, string>,
    schema: T,
    more: Pick<Request, "method"> & { json?: unknown } = {},
  ): Promise<z.infer<T>> {
    const answer = await this.ask(who, {
      method: more.method ?? "GET",
      url: `${url}?${new URLSearchParams(params)}`,
      ...(more.json !== undefined && {
        headers: { "content-type": "application/json; charset=UTF-8" },
        body: JSON.stringify(more.json),
      }),
    });
    if (!isOk(answer)) throw refusalOf(answer, this.now());
    return read("youtube_shorts", schema, answer.body);
  }

  async channel(who: Pick<Who, "secret" | "signal">) {
    const { items } = await this.json(
      who,
      `${DATA}/channels`,
      { part: "snippet,statistics", mine: "true" },
      z.object({ items: z.array(Channel).optional() }),
    );
    return items?.[0];
  }
}

/** The size of the film stays with its address: asking how far it got needs it. */
const BYTES = "#bytes=";

export class YouTube implements PlatformPart {
  readonly platform = "youtube_shorts" as const;
  readonly can = PLATFORM_CAN.youtube_shorts;

  /** The videos that arrived and were in no list yet, and since when; one that was in a list is over when it is not. */
  private readonly unlisted = new Map<string, number>();

  /** The videos whose hour was removed and that still showed it: the hour, since when, and the last time it was removed. */
  private readonly hourless = new Map<
    string,
    { hour: string; since: number; askedAt: number }
  >();

  constructor(private readonly client: Client) {}

  /**
   * The lasting access is the refresh token: it does not change, and only a new
   * sign-in moves its end. A new hour's access proves it.
   */
  async renew(who: Who): ReturnType<PlatformPart["renew"]> {
    await this.itsChannel(who);
    return { secret: who.secret, ...(await this.end(who)) };
  }

  /** What Google said of its end with the access of this hour. */
  private async end(who: Who): Promise<{ endsAt?: Date }> {
    const { endsAt } = await this.client.token(who);
    return endsAt ? { endsAt } : {};
  }

  async account(who: Who): ReturnType<PlatformPart["account"]> {
    const { snippet, statistics } = await this.itsChannel(who);
    return {
      name: snippet.title,
      pictureUrl: pictureOf(snippet.thumbnails),
      followers: counted(statistics?.subscriberCount),
      ...(await this.end(who)),
    };
  }

  /**
   * An address for the bytes. The video it becomes is private, and that is
   * always said: left out, it would be public ("videos.insert").
   */
  async start(
    who: Who,
    { film, texts, aiLabel, publishAt }: PostItem,
  ): Promise<Started> {
    const upload = await this.session(
      who,
      "videos",
      { part: "snippet,status" },
      { bytes: film.bytes, mime: "video/mp4" },
      {
        snippet: { title: texts.title, description: texts.description },
        status: {
          privacyStatus: "private",
          ...(publishAt && { publishAt: publishAt.toISOString() }),
          // Whether it is made for kids follows the channel's own setting.
          ...(aiLabel && { containsSyntheticMedia: true }),
        },
      },
    );
    return { ref: null, upload: `${upload}${BYTES}${film.bytes}` };
  }

  async look(who: Who, post: Started): Promise<PostLook> {
    let id = post.ref;
    if (post.upload !== null) {
      const arrived = await this.arrived(who, post.upload);
      if (arrived.state !== "there") return arrived;
      id = arrived.id;
    }
    // One that is not in the answer does not exist, or is not this channel's.
    const v = id === null ? undefined : await this.video(who, id);
    if (!v)
      return post.upload !== null && id !== null && this.justArrived(id)
        ? { state: "waiting" }
        : { state: "gone" };
    this.unlisted.set(v.id, -Infinity);
    const { uploadStatus, privacyStatus, publishAt } = v.status;
    if (uploadStatus === "deleted") return { state: "gone" };
    if (uploadStatus === "failed" || uploadStatus === "rejected")
      return { state: "refused", problem: "film_refused" };
    // Not private: whoever made it so, it is out.
    if (privacyStatus !== "private")
      return { state: "online", ref: v.id, link: linkOf(v.id) };
    if (publishAt) return { state: "scheduled", ref: v.id };
    const { items } = await this.client.json(
      who,
      `${DATA}/videos`,
      { part: "processingDetails", id: v.id },
      z.object({
        items: z
          .array(
            z.object({
              processingDetails: z
                .object({ processingStatus: z.string().optional() })
                .optional(),
            }),
          )
          .optional(),
      }),
    );
    switch (items?.[0]?.processingDetails?.processingStatus) {
      case "succeeded":
        return { state: "ready", ref: v.id };
      case "failed":
      case "terminated":
        return { state: "refused", problem: "film_refused" };
      default:
        return { state: "waiting" };
    }
  }

  /** Else a list that is behind would cost a second upload. */
  private justArrived(id: string): boolean {
    const now = this.client.now();
    const since = this.unlisted.get(id) ?? now;
    this.unlisted.set(id, since);
    return now - since < LISTED_MS;
  }

  async publish(who: Who, ref: string): Promise<void> {
    const v = await this.own(who, ref);
    if (v.status.privacyStatus !== "private") return;
    await this.update(who, v, { privacyStatus: "public" });
  }

  readonly cover = async (
    who: Who,
    ref: string,
    file: { bytes: number; mime: string },
  ): Promise<string> =>
    this.session(who, "thumbnails/set", { videoId: ref }, file);

  readonly early = {
    manage: (ref: string) =>
      `https://studio.youtube.com/video/${encodeURIComponent(ref)}/edit`,
    change: async (
      who: Who,
      ref: string,
      { publishAt, texts }: { publishAt: Date; texts: PostItem["texts"] },
    ): Promise<void> => {
      // "If the date is in the past, the video is published at once."
      if (publishAt.getTime() < this.client.now() + NEAR_MS)
        throw new PlatformError(this.platform, "refused");
      const v = await this.own(who, ref);
      // Nor one whose old hour comes meanwhile: it would be hidden again.
      if (v.status.privacyStatus !== "private" || this.isNear(v))
        throw new PlatformError(this.platform, "refused");
      this.hourless.delete(ref);
      await this.update(
        who,
        v,
        { privacyStatus: "private", publishAt: publishAt.toISOString() },
        texts,
      );
    },
    /**
     * Deleting is the only way back ("videos.delete"), and it takes a public
     * video as well. So its hour is removed first, and only one that is seen
     * private and without an hour is deleted: nothing can publish that. And
     * only before that hour: after it, it may have been public for a moment.
     * YouTube can show the old hour for a while after that: then it is not
     * deleted yet, and the next call only looks again, until `SHOWN_MS`.
     */
    takeBack: async (who: Who, ref: string): Promise<"gone" | "not_yet"> => {
      const { now } = this.client;
      const refused = () => new PlatformError(this.platform, "refused");
      let v = await this.video(who, ref);
      if (!v) return "gone";
      const before = this.hourless.get(ref);
      const hour = v.status.publishAt ?? before?.hour;
      if (v.status.privacyStatus === "private" && v.status.publishAt) {
        if (this.isNear(v)) throw refused();
        const known =
          before && before.hour === v.status.publishAt ? before : undefined;
        if (!known || now() - known.askedAt >= SHOWN_MS) {
          await this.update(who, v, { privacyStatus: "private" });
          const askedAt = now();
          this.hourless.set(ref, {
            hour: v.status.publishAt,
            since: known?.since ?? askedAt,
            askedAt,
          });
          v = await this.video(who, ref);
          if (!v) return "gone";
        }
      }
      const { privacyStatus, publishAt } = v.status;
      const told = this.hourless.get(ref);
      if (
        privacyStatus === "private" &&
        told &&
        publishAt === told.hour &&
        now() - told.since < SHOWN_MS &&
        Date.parse(publishAt) > now() + TELL_MS
      )
        return "not_yet";
      if (
        privacyStatus !== "private" ||
        publishAt ||
        (hour && Date.parse(hour) <= now())
      ) {
        // Its hour is seen removed: the next look decides without this one.
        if (!publishAt) this.hourless.delete(ref);
        throw refused();
      }
      const answer = await this.client.ask(who, {
        method: "DELETE",
        url: `${DATA}/videos?${new URLSearchParams({ id: v.id })}`,
      });
      if (!isOk(answer) && reasonOf(answer) !== "videoNotFound")
        throw refusalOf(answer, now());
      this.hourless.delete(ref);
      return "gone";
    },
  };

  private isNear({ status: { publishAt } }: Video): boolean {
    return (
      publishAt !== undefined &&
      Date.parse(publishAt) < this.client.now() + NEAR_MS
    );
  }

  async find(who: Who, link: string): Promise<string | null> {
    const id = idIn(link);
    if (!id) {
      await this.client.token(who);
      return null;
    }
    return (await this.video(who, id))?.id ?? null;
  }

  async numbers(who: Who, ref: string): Promise<PostNumbers> {
    const v = await this.own(who, ref, "snippet,status,statistics");
    const since = v.snippet.publishedAt;
    const [[seconds, shares] = [], curve] = await Promise.all([
      this.report(who, v, "averageViewDuration,shares").then((r) => r[0]),
      this.report(who, v, "audienceWatchRatio", "elapsedVideoTimeRatio"),
    ]);
    const watching = curve
      .toSorted(([a], [b]) => Number(a) - Number(b))
      .map(([, ratio]) => Number(ratio));
    const average = typeof seconds === "number" ? seconds * SECOND : null;
    return {
      views: counted(v.statistics?.viewCount),
      likes: counted(v.statistics?.likeCount),
      comments: counted(v.statistics?.commentCount),
      shares: counted(shares),
      saves: null,
      averageWatchMs: counted(average),
      after3s: null,
      watching:
        watching.length > 1 && watching.every((n) => n >= 0 && n <= 1000)
          ? watching
          : null,
      final: olderThan(since, SETTLED_MS, this.client.now()),
    };
  }

  /** Rows of the reports; none without the permission, which only the numbers need. */
  private async report(
    who: Who,
    v: Video,
    metrics: string,
    dimensions?: string,
  ): Promise<(string | number)[][]> {
    const day = (at: number) => new Date(at).toISOString().slice(0, 10);
    const from = Date.parse(v.snippet.publishedAt ?? "");
    try {
      const { rows } = await this.client.json(
        who,
        REPORTS,
        {
          ids: "channel==MINE",
          startDate: day(Number.isFinite(from) ? from - DAY : 0),
          endDate: day(this.client.now()),
          metrics,
          filters: `video==${v.id}`,
          ...(dimensions && { dimensions }),
        },
        Report,
      );
      return rows ?? [];
    } catch (error) {
      if (error instanceof PlatformError && error.problem !== "no_answer")
        return [];
      throw error;
    }
  }

  private async itsChannel(who: Who) {
    const its = await this.client.channel(who);
    if (!its) throw new PlatformError(this.platform, "account_refused");
    if (its.id !== who.externalId)
      throw new PlatformError(this.platform, "sign_in");
    return its;
  }

  /** A video of this channel. "Invalid or inaccessible video IDs are omitted." */
  private async video(
    who: Who,
    id: string,
    part = "snippet,status",
  ): Promise<Video | undefined> {
    const { items } = await this.client.json(
      who,
      `${DATA}/videos`,
      { part, id },
      z.object({ items: z.array(Video) }),
    );
    return items.find(
      (v) => v.id === id && v.snippet.channelId === who.externalId,
    );
  }

  private async own(who: Who, id: string, part?: string): Promise<Video> {
    const v = await this.video(who, id, part);
    if (!v) throw new PlatformError(this.platform, "refused");
    return v;
  }

  /** What is left out of a part is cleared ("videos.update"): so all is sent back. */
  private async update(
    who: Who,
    { id, snippet, status }: Video,
    to: { privacyStatus: string; publishAt?: string },
    texts?: PostItem["texts"],
  ): Promise<void> {
    const { license, embeddable, publicStatsViewable } = status;
    const { categoryId, tags, defaultAudioLanguage } = snippet;
    await this.client.json(
      who,
      `${DATA}/videos`,
      { part: texts ? "snippet,status" : "status" },
      z.object({}),
      {
        method: "PUT",
        json: {
          id,
          status: { license, embeddable, publicStatsViewable, ...to },
          ...(texts && {
            snippet: {
              title: texts.title,
              description: texts.description,
              categoryId,
              tags,
              defaultAudioLanguage,
            },
          }),
        },
      },
    );
  }

  /** "Resumable Uploads", steps 1 and 2: the answer names the address for the bytes. */
  private async session(
    who: Who,
    what: string,
    params: Record<string, string>,
    file: { bytes: number; mime: string },
    json?: unknown,
  ): Promise<string> {
    const answer = await this.client.ask(who, {
      method: "POST",
      url: `${UPLOAD}/${what}?${new URLSearchParams({ uploadType: "resumable", ...params })}`,
      headers: {
        "x-upload-content-length": String(file.bytes),
        "x-upload-content-type": file.mime,
        ...(json !== undefined && {
          "content-type": "application/json; charset=UTF-8",
        }),
      },
      body: json === undefined ? "" : JSON.stringify(json),
    });
    if (!isOk(answer)) throw refusalOf(answer, this.client.now());
    const to = answer.headers.get("location") ?? "";
    // The worker sends the film wherever this leads.
    if (!isGoogle(to)) throw new PlatformError(this.platform, "no_answer");
    return to;
  }

  /** "Check the status of a resumable upload": the finished one answers with its video. */
  private async arrived(
    who: Who,
    upload: string,
  ): Promise<
    { state: "there"; id: string } | { state: "waiting" } | { state: "gone" }
  > {
    const [to = "", bytes = ""] = upload.split(BYTES);
    if (!isGoogle(to) || !/^\d+$/.test(bytes)) {
      await this.client.token(who);
      return { state: "gone" };
    }
    const answer = await this.client.ask(who, {
      method: "PUT",
      url: to,
      headers: { "content-range": `bytes */${bytes}` },
      body: "",
    });
    if (answer.status === 308) return { state: "waiting" };
    // The session is over, and a film that did not arrive is nowhere.
    if (answer.status === 404 || answer.status === 410)
      return { state: "gone" };
    if (!isOk(answer)) throw refusalOf(answer, this.client.now());
    const { id } = read(
      this.platform,
      z.object({ id: z.string().min(1) }),
      answer.body,
    );
    return { state: "there", id };
  }
}

const isGoogle = (address: string): boolean => {
  const url = URL.canParse(address) ? new URL(address) : undefined;
  return (
    url?.protocol === "https:" && /(^|\.)googleapis\.com$/.test(url.hostname)
  );
};

const linkOf = (id: string) => `https://www.youtube.com/shorts/${id}`;

function idIn(link: string): string | undefined {
  const url = URL.canParse(link) ? new URL(link) : undefined;
  if (!url) return undefined;
  const id =
    url.hostname === "youtu.be"
      ? url.pathname.slice(1)
      : /(^|\.)youtube\.com$/.test(url.hostname)
        ? (/^\/(?:shorts|live|embed)\/([^/]+)/.exec(url.pathname)?.[1] ??
          url.searchParams.get("v"))
        : undefined;
  return id && /^[\w-]+$/.test(id) ? id : undefined;
}

const pictureOf = (
  thumbnails: z.infer<typeof Channel>["snippet"]["thumbnails"],
): string | null =>
  (thumbnails?.high ?? thumbnails?.medium ?? thumbnails?.default)?.url ?? null;

export class GoogleSignIn implements SignIn {
  readonly platforms = ["youtube_shorts"] as const;

  constructor(private readonly client: Client) {}

  url({ state, redirectUri, challenge }: Parameters<SignIn["url"]>[0]): string {
    const url = new URL(CONSENT);
    url.search = new URLSearchParams({
      client_id: this.client.google.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: [NEEDS, ...NUMBERS].join(" "),
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      // Without both, a second sign-in gives no lasting access.
      access_type: "offline",
      prompt: "consent select_account",
    }).toString();
    return url.toString();
  }

  /** One sign-in is one channel: the owner chose it in Google's window. */
  async finish({
    code,
    redirectUri,
    verifier,
    signal,
  }: Parameters<SignIn["finish"]>[0]): Promise<SignInChoice[]> {
    const its = await this.client.google.token(
      {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      },
      signal,
    );
    // Each permission can be unticked in Google's window.
    if (!its.scope?.split(" ").includes(NEEDS))
      return [
        {
          name: "YouTube",
          accounts: {},
          missing: { youtube_shorts: "not_allowed" },
        },
      ];
    if (!its.refresh_token)
      throw new PlatformError("youtube_shorts", "sign_in");
    const secret = its.refresh_token;
    const channel = await this.client.channel({ secret, signal });
    if (!channel) return [];
    // At the sign-in or, right after it, with the first access of an hour.
    const { endsAt } = await this.client.token({ secret, signal });
    const { title: name } = channel.snippet;
    return [
      {
        name,
        accounts: {
          youtube_shorts: {
            externalId: channel.id,
            name,
            secret,
            endsAt: endOf(its, this.client.now()) ?? endsAt ?? null,
          },
        },
        missing: {},
      },
    ];
  }
}

export function google(keys: GoogleKeys, fetchImpl: Fetch, now: () => number) {
  const client = new Client(new Google(keys, fetchImpl), fetchImpl, now);
  return { part: new YouTube(client), signIn: new GoogleSignIn(client) };
}
