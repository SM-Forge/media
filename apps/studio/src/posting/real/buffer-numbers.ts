import type { PostNumbers } from "@media/schema";
import { z } from "zod";
import {
  PlatformError,
  type Followed,
  type Listed,
  type ListedPosts,
  type Who,
} from "../platform.js";
import {
  bufferAccess,
  type BufferClient,
  type monthlyAllowance,
} from "./buffer.js";
import { counted } from "./http.js";

// The numbers of the TikTok posts, as Buffer lists them (V16-4, ADR-M33). One
// request tells all posts of an account: the free plan counts each one.

const DAY = 24 * 3_600_000;
/** What is left of the 30 days for posting: with less, the numbers wait. */
const POSTING_SHARE = 200;
/** One page is a month and a half of daily videos. */
const PAGE = 50;
const PAGES = 5;
/** The owner can say late that a post is out: so much older ones are looked at. */
const LATE_MS = 30 * DAY;

const time = z.iso.datetime({ offset: true });
const post = z.object({
  id: z.string().min(1),
  createdAt: time,
  externalLink: z.string().nullish(),
  metricsUpdatedAt: time.nullish(),
  metrics: z
    .array(z.object({ type: z.string(), value: z.number().nullable() }))
    .nullish(),
});
type BufferPost = z.infer<typeof post>;
const told = z.object({
  posts: z.object({
    edges: z.array(z.object({ node: post })).nullable(),
    pageInfo: z.object({
      hasNextPage: z.boolean(),
      endCursor: z.string().nullish(),
    }),
  }),
});
type Told = z.infer<typeof told>;
type Allowance = ReturnType<typeof monthlyAllowance>;
const QUERY = `query Numbers($input: PostsInput!, $first: Int, $after: String) {
  posts(input:$input,first:$first,after:$after) {
    edges { node { id createdAt externalLink metricsUpdatedAt metrics { type value } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

/** The id of the video in a TikTok link; null: a short link, or none of TikTok. */
export function videoIdOf(link: string): string | null {
  const text = link.trim();
  const url = URL.parse(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  if (!url || !/^(www\.|m\.)?tiktok\.com$/.test(url.hostname)) return null;
  return /\/(?:video|v)\/(\d+)(?:\.html)?\/?$/.exec(url.pathname)?.[1] ?? null;
}

/** Posting stores what kind of id it is. */
const idOf = (ref: string) => ref.replace(/^post:/, "");

function finder({ ref, link }: Followed) {
  const id = ref && idOf(ref);
  const video = link && videoIdOf(link);
  if (!id && !video) return null;
  return (p: BufferPost) =>
    p.id === id ||
    (!!video && !!p.externalLink && videoIdOf(p.externalLink) === video);
}

/** Null: nothing is given yet. Buffer writes 0 for what TikTok did not tell. */
function readingOf(p: BufferPost): (Listed & object)["reading"] {
  const value = (type: string) =>
    counted(p.metrics?.find((m) => m.type === type)?.value);
  const views = value("views");
  if (!p.metricsUpdatedAt || !views) return null;
  const seconds = p.metrics?.find(
    (m) => m.type === "averageTimeWatched",
  )?.value;
  return {
    at: new Date(p.metricsUpdatedAt),
    numbers: {
      views,
      likes: value("reactions"),
      comments: value("comments"),
      shares: value("shares"),
      saves: null,
      // Whoever viewed it has watched some of it.
      averageWatchMs: seconds ? counted(seconds * 1000) : null,
      after3s: null,
      watching: null,
      final: false,
    },
  };
}

export class BufferNumbers {
  constructor(private readonly client: Pick<BufferClient, "query">) {}

  /** The newest posts first, until all that are asked for are found. */
  async numbersOfAll(
    { secret, externalId, signal }: Who,
    wanted: readonly Followed[],
    since: Date,
  ): Promise<ListedPosts> {
    const { key, organizationId } = bufferAccess(secret);
    const finders = wanted.map(finder);
    const listed: BufferPost[] = [];
    let after: string | null = null;
    let waitUntil: Date | null = null;
    let whole = false;
    for (let page = 0; page < PAGES && !whole && !waitUntil; page += 1) {
      const read: { data: Told; allowance: Allowance } = await this.client
        .query(
          key,
          QUERY,
          {
            input: {
              organizationId,
              filter: { channelIds: [externalId], status: ["sent"] },
              sort: [{ field: "createdAt", direction: "desc" }],
            },
            first: PAGE,
            after,
          },
          told,
          signal,
        )
        .catch((error: unknown) => {
          // The key lacks a permission. It may still post: only the numbers say so.
          throw error instanceof PlatformError && error.problem === "refused"
            ? new PlatformError("tiktok", "account_refused")
            : error;
        });
      const { edges, pageInfo } = read.data.posts;
      const posts = (edges ?? []).map((e) => e.node);
      listed.push(...posts);
      if (read.allowance && read.allowance.left < POSTING_SHARE)
        waitUntil = read.allowance.reset;
      after = pageInfo.endCursor ?? null;
      const last = posts.at(-1);
      whole =
        !pageInfo.hasNextPage ||
        !after ||
        !last ||
        Date.parse(last.createdAt) < since.getTime() - LATE_MS ||
        finders.every((is) => !is || listed.some(is));
    }
    return {
      waitUntil,
      posts: finders.map((is) => {
        const found = is && listed.find(is);
        if (found) return { ref: found.id, reading: readingOf(found) };
        return is && !whole ? "unknown" : "missing";
      }),
    };
  }

  async find(who: Who, link: string): Promise<string | null> {
    const found = await this.one(who, { ref: null, link });
    return found && `post:${found.ref}`;
  }

  async numbers(who: Who, ref: string): Promise<PostNumbers> {
    const found = await this.one(who, { ref, link: null });
    if (!found) throw new PlatformError("tiktok", "refused");
    return (
      found.reading?.numbers ?? {
        views: null,
        likes: null,
        comments: null,
        shares: null,
        saves: null,
        averageWatchMs: null,
        after3s: null,
        watching: null,
        final: false,
      }
    );
  }

  private async one(who: Who, post: Followed) {
    const { posts } = await this.numbersOfAll(who, [post], new Date(0));
    if (posts[0] === "unknown") throw new PlatformError("tiktok", "no_answer");
    return posts[0] === "missing" ? null : posts[0]!;
  }
}
