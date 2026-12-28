import { createHmac } from "node:crypto";
import type { PlatformProblem, PostingPlatform } from "@media/schema";
import { z } from "zod";
import {
  PlatformError,
  type MissingReason,
  type NewAccount,
  type SignIn,
  type SignInChoice,
  type Who,
} from "../platform.js";
import {
  isOk,
  read,
  request,
  retryAt,
  type Answer,
  type Fetch,
} from "./http.js";

// What Instagram and Facebook share: the Graph API and one sign-in. From
// developers.facebook.com/documentation, read on 2026-12-28; the page is named
// at each fact. What the pages leave open is in ADR-M23.

/** "Graph API Changelog": introduced on 2026-11-04, no end announced. */
const VERSION = "v27.0";
export const GRAPH = `https://graph.facebook.com/${VERSION}`;
const HOUR = 3_600_000;

export interface MetaKeys {
  appId: string;
  appSecret: string;
  /** "Facebook Login for Business": a configuration takes the place of the permissions. */
  configId?: string | undefined;
}

const Failure = z.object({
  error: z.object({
    code: z.number(),
    error_subcode: z.number().optional(),
    is_transient: z.boolean().optional(),
  }),
});

/** A refusal with its numbers. Its words stay behind: they can quote a link. */
export class MetaRefusal extends PlatformError {
  constructor(
    platform: PostingPlatform,
    problem: PlatformProblem,
    retry: Date | null,
    readonly code: number,
    readonly subcode: number,
  ) {
    super(platform, problem, retry);
  }

  /** It could not read this object. That does not prove that there is none. */
  get unreadable(): boolean {
    return this.code === 100 || [2207006, 2207008].includes(this.subcode);
  }
}

/**
 * "Instagram Platform error codes", and the last table of "Reels Publishing
 * API" for Facebook. One number means one thing in both.
 */
const BY_SUBCODE: Record<number, PlatformProblem> = {
  2207042: "limit",
  2207050: "account_refused",
  2207051: "account_refused",
  2207010: "text_refused",
  2207040: "text_refused",
  2207004: "film_refused",
  2207005: "film_refused",
  2207009: "film_refused",
  2207026: "film_refused",
  2207052: "film_refused",
  1363040: "film_refused",
  1363127: "film_refused",
  1363128: "film_refused",
  1363129: "film_refused",
  // "Try again": nobody knows how far it got.
  2207001: "no_answer",
  2207003: "no_answer",
  2207032: "no_answer",
  2207053: "no_answer",
  2207008: "no_answer",
};

export const problemOfSubcode = (code: number): PlatformProblem | undefined =>
  BY_SUBCODE[code];

function problemOf(code: number, transient: boolean): PlatformProblem {
  if (code === 190) return "sign_in";
  // 613 and 80001 are in the references of `video_reels` and `video_insights`.
  // 4, 17 and 32 are the app's, the person's and the Page's limit: the page
  // "Rate Limits" was not online on 2026-12-28 (ADR-M23).
  if ([4, 9, 17, 32, 613].includes(code) || (code >= 80000 && code < 80100))
    return "limit";
  if (code === 10 || (code >= 200 && code < 300) || code === 368)
    return "account_refused";
  if (code === 352 || code === 6000) return "film_refused";
  if (transient || [-2, -1, 1, 2].includes(code)) return "no_answer";
  return BY_SUBCODE[code] ?? "refused";
}

function refusalOf(
  platform: PostingPlatform,
  answer: Answer,
  now: number,
): PlatformError {
  const failure = Failure.safeParse(answer.body);
  if (!failure.success)
    return new PlatformError(
      platform,
      answer.status >= 400 && answer.status < 500 ? "refused" : "no_answer",
    );
  const { code, error_subcode = 0, is_transient } = failure.data.error;
  const problem =
    BY_SUBCODE[error_subcode] ?? problemOf(code, is_transient ?? false);
  return new MetaRefusal(
    platform,
    problem,
    // The limits are counted over a moving day, and no page says how to learn
    // when there is room again: so it is tried every hour.
    problem === "limit" ? retryAt(answer, now, HOUR) : null,
    code,
    error_subcode,
  );
}

type Params = Record<string, string | undefined>;

export class Meta {
  // Private for real, so that no log or inspection of the object shows it.
  readonly #keys: MetaKeys;

  constructor(
    keys: MetaKeys,
    readonly fetchImpl: Fetch,
    readonly now: () => number,
  ) {
    this.#keys = keys;
  }

  get app(): Pick<MetaKeys, "appId" | "configId"> {
    return { appId: this.#keys.appId, configId: this.#keys.configId };
  }

  /**
   * "Login Security": every call from a server is signed, with a proof that is
   * good for five minutes. The access goes in the header, never in an address.
   */
  async graph<T extends z.ZodType>(
    platform: PostingPlatform,
    { secret, signal }: Pick<Who, "secret" | "signal">,
    method: "GET" | "POST",
    path: string,
    params: Params,
    schema: T,
  ): Promise<z.infer<T>> {
    const time = Math.floor(this.now() / 1000);
    const all = new URLSearchParams({
      ...Object.fromEntries(
        Object.entries(params).filter(([, v]) => v !== undefined),
      ),
      appsecret_time: String(time),
      appsecret_proof: createHmac("sha256", this.#keys.appSecret)
        .update(`${secret}|${time}`)
        .digest("hex"),
    } as Record<string, string>);
    const answer = await request(this.fetchImpl, platform, {
      method,
      url: `${GRAPH}/${path}${method === "GET" ? `?${all}` : ""}`,
      headers: { authorization: `Bearer ${secret}` },
      ...(method === "POST" && { body: all }),
      signal,
    });
    if (!isOk(answer)) throw refusalOf(platform, answer, this.now());
    return read(platform, schema, answer.body);
  }

  /** "Manually Build a Login Flow" and "Long-Lived Access Tokens": both are a GET. */
  async token(
    params: Record<string, string>,
    signal: AbortSignal,
  ): Promise<string> {
    const url = new URL(`${GRAPH}/oauth/access_token`);
    url.search = new URLSearchParams({
      client_id: this.#keys.appId,
      client_secret: this.#keys.appSecret,
      ...params,
    }).toString();
    const answer = await request(this.fetchImpl, "facebook", { url, signal });
    if (!isOk(answer)) throw refusalOf("facebook", answer, this.now());
    return read(
      "facebook",
      z.object({ access_token: z.string().min(1) }),
      answer.body,
    ).access_token;
  }

  /** Whether the access is good: what cannot be named is asked for with nothing else. */
  async signedIn(platform: PostingPlatform, who: Who): Promise<void> {
    await this.graph(
      platform,
      who,
      "GET",
      "me",
      { fields: "id" },
      z.object({}),
    );
  }
}

const PageId = z.string().regex(/^\d+$/);
/** "User Accounts" and "Get started with Instagram API with Facebook Login". */
const Pages = z.object({
  data: z.array(
    z.object({
      id: PageId,
      name: z.string(),
      access_token: z.string().min(1).optional(),
      tasks: z.array(z.string()).optional(),
      instagram_business_account: z
        .object({ id: PageId, username: z.string().optional() })
        .optional(),
    }),
  ),
  paging: z
    .object({
      next: z.string().optional(),
      cursors: z.object({ after: z.string().optional() }).optional(),
    })
    .optional(),
});

const Permissions = z.object({
  data: z.array(z.object({ permission: z.string(), status: z.string() })),
});

/** What each platform cannot do without. "Content Publishing", "Reels Publishing API". */
const NEEDS = {
  instagram: [
    "instagram_basic",
    "instagram_content_publish",
    "pages_show_list",
    "pages_read_engagement",
  ],
  facebook: ["pages_show_list", "pages_read_engagement", "pages_manage_posts"],
} as const;
/** For the numbers alone: without them the account still posts ("Media Insights", "Video Insights"). */
const NUMBERS = {
  instagram: ["instagram_manage_insights"],
  facebook: ["read_insights", "pages_manage_engagement"],
} as const;
/**
 * Without it `me/accounts` leaves out every Page that belongs to a Business
 * portfolio, and says nothing (changelog of version 17). Asked for, not needed.
 */
const PORTFOLIO = "business_management";
const MAX_PAGES = 5;

export class MetaSignIn implements SignIn {
  readonly platforms = ["instagram", "facebook"] as const;

  constructor(private readonly meta: Meta) {}

  url({
    state,
    redirectUri,
    instagramOnly,
  }: Parameters<SignIn["url"]>[0]): string {
    const { appId, configId } = this.meta.app;
    const url = new URL(`https://www.facebook.com/${VERSION}/dialog/oauth`);
    url.search = new URLSearchParams({
      client_id: appId,
      redirect_uri: redirectUri,
      state,
      response_type: "code",
      ...(configId
        ? { config_id: configId }
        : {
            scope: [
              ...new Set([
                ...NEEDS.instagram,
                ...NUMBERS.instagram,
                ...(instagramOnly
                  ? []
                  : [...NEEDS.facebook, ...NUMBERS.facebook]),
                PORTFOLIO,
              ]),
            ].join(","),
            // One that was refused before is asked for again.
            auth_type: "rerequest",
          }),
    }).toString();
    return url.toString();
  }

  /**
   * The access of a Page, taken from a long-lived one of the person, has no end
   * date ("Long-Lived Access Tokens"). It is worth less than the person's:
   * one Page, and the Instagram account that belongs to it.
   */
  async finish({
    code,
    redirectUri,
    instagramOnly,
    signal,
  }: Parameters<SignIn["finish"]>[0]): Promise<SignInChoice[]> {
    const short = await this.meta.token(
      { code, redirect_uri: redirectUri },
      signal,
    );
    const secret = await this.meta.token(
      { grant_type: "fb_exchange_token", fb_exchange_token: short },
      signal,
    );
    const who = { secret, signal };
    const { data } = await this.meta.graph(
      "facebook",
      who,
      "GET",
      "me/permissions",
      {},
      Permissions,
    );
    const granted = new Set(
      data.filter((p) => p.status === "granted").map((p) => p.permission),
    );
    const allowed = (p: "instagram" | "facebook") =>
      NEEDS[p].every((name) => granted.has(name));
    const choices: SignInChoice[] = [];
    let after: string | undefined;
    for (let i = 0; i < MAX_PAGES; i += 1) {
      const page = await this.meta.graph(
        "facebook",
        who,
        "GET",
        "me/accounts",
        {
          fields:
            "id,name,access_token,tasks,instagram_business_account{id,username}",
          limit: "100",
          after,
        },
        Pages,
      );
      for (const p of page.data) {
        const accounts: SignInChoice["accounts"] = {};
        const missing: Partial<Record<PostingPlatform, MissingReason>> = {};
        const mayPost =
          p.access_token !== undefined &&
          (p.tasks?.some((t) => t === "CREATE_CONTENT" || t === "MANAGE") ??
            true);
        const its = (externalId: string, name: string): NewAccount => ({
          externalId,
          name,
          secret: p.access_token!,
          endsAt: null,
        });
        const ig = p.instagram_business_account;
        if (!ig) missing.instagram = "not_linked";
        else if (!mayPost || !allowed("instagram"))
          missing.instagram = "not_allowed";
        else accounts.instagram = its(ig.id, ig.username ?? p.name);
        if (!mayPost || instagramOnly || !allowed("facebook"))
          missing.facebook = "not_allowed";
        else accounts.facebook = its(p.id, p.name);
        choices.push({ name: p.name, accounts, missing });
      }
      after = page.paging?.next && page.paging.cursors?.after;
      if (!after) break;
    }
    return choices;
  }
}

/** One value of an insight; undefined: it is not there. */
export const Insights = z.object({
  data: z.array(
    z.object({
      name: z.string(),
      values: z.array(z.object({ value: z.unknown().optional() })).optional(),
      total_value: z.object({ value: z.unknown().optional() }).optional(),
    }),
  ),
});
export function insight(
  { data }: z.infer<typeof Insights>,
  name: string,
): unknown {
  const its = data.find((d) => d.name === name);
  return its?.values?.at(-1)?.value ?? its?.total_value?.value;
}

/** Numbers can still change this long ("Media Insights": up to 48 hours). */
export const SETTLED_MS = 48 * HOUR;
export const olderThan = (
  time: string | undefined,
  ms: number,
  now: number,
): boolean => {
  const at = Date.parse(time ?? "");
  return Number.isFinite(at) && now - at >= ms;
};
