import type { Language, TopicSource, TrendCandidate } from "@media/schema";
import { decode, parseFeed } from "./feed.js";
import { SourceError, getJson, getText, type Fetch } from "./http.js";

/** At most this many candidates come from one source. */
export const PER_SOURCE = 25;
/** How far back a "trending" item may go. */
export const RECENT_DAYS = 3;
/** GitHub has no trending API: repositories created this recently, by stars. */
export const GITHUB_WINDOW_DAYS = 7;

export interface SourceDeps {
  fetch: Fetch;
  now: () => Date;
  /** YOUTUBE_API_KEY (YouTube Data API, free quota); without it YouTube search is skipped. */
  youtubeApiKey?: string | undefined;
  language: Language;
  signal?: AbortSignal | undefined;
}

/** Thrown when a source cannot run here (e.g. no API key); the scan reports it as skipped. */
export class SourceSkipped extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SourceSkipped";
  }
}

/**
 * Fetches one topic source (PRD FR-TP-2: free APIs and feeds only) and maps
 * it to candidates. What a source says is data: it only ever becomes text in
 * a candidate, never an instruction to the worker.
 */
export async function fetchSource(
  source: TopicSource,
  deps: SourceDeps,
): Promise<TrendCandidate[]> {
  const items = await fetchItems(source, deps);
  // GitHub's own query already bounds the window (GITHUB_WINDOW_DAYS).
  const days =
    source.type === "github_trending" ? GITHUB_WINDOW_DAYS : RECENT_DAYS;
  const since = deps.now().getTime() - days * 86_400_000;
  return items
    .filter((c) => c.publishedAt === null || Date.parse(c.publishedAt) >= since)
    .slice(0, PER_SOURCE);
}

function fetchItems(
  source: TopicSource,
  deps: SourceDeps,
): Promise<TrendCandidate[]> {
  switch (source.type) {
    case "hacker_news":
      return hackerNews(source, deps);
    case "github_trending":
      return github(source, deps);
    case "product_hunt":
      return feed(
        source,
        "https://www.producthunt.com/feed",
        "on Product Hunt",
        deps,
      );
    case "subreddit":
      return reddit(source, deps);
    case "youtube_search":
      return youtube(source, deps);
    case "rss":
      return feed(source, source.url, "in the feed", deps);
  }
}

/** Builds a candidate, trimming each text to its schema limit; undefined when it has no usable title or URL. */
function candidate(
  source: TopicSource,
  fields: {
    title: unknown;
    url: unknown;
    summary?: unknown;
    signal: string;
    publishedAt?: unknown;
  },
): TrendCandidate | undefined {
  const title = clean(fields.title, 300);
  const url = typeof fields.url === "string" ? fields.url : "";
  if (!title || !/^https?:\/\/\S+$/.test(url) || url.length > 2000)
    return undefined;
  const published =
    typeof fields.publishedAt === "string" &&
    !Number.isNaN(Date.parse(fields.publishedAt))
      ? new Date(fields.publishedAt).toISOString()
      : typeof fields.publishedAt === "number"
        ? new Date(fields.publishedAt).toISOString()
        : null;
  return {
    source,
    title,
    url,
    summary: clean(fields.summary, 500),
    signal: fields.signal.slice(0, 120),
    publishedAt: published,
  };
}

/** Plain one-line text with no control characters, at most `max` characters. */
function clean(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const flat = value
    .replace(/\p{Cc}+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v)
    ? v.filter(
        (x): x is Record<string, unknown> =>
          typeof x === "object" && x !== null,
      )
    : [];
const keep = (xs: (TrendCandidate | undefined)[]) =>
  xs.filter((x): x is TrendCandidate => x !== undefined);

/** Hacker News front page, through the free Algolia HN API. */
async function hackerNews(
  source: TopicSource,
  deps: SourceDeps,
): Promise<TrendCandidate[]> {
  const body = (await getJson(
    deps.fetch,
    "https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30",
    {},
    deps.signal,
  )) as { hits?: unknown };
  return keep(
    list(body.hits).map((hit) =>
      candidate(source, {
        title: hit.title,
        url:
          typeof hit.url === "string" && hit.url
            ? hit.url
            : `https://news.ycombinator.com/item?id=${encodeURIComponent(String(hit.objectID ?? ""))}`,
        signal: `${n(hit.points)} points, ${n(hit.num_comments)} comments on Hacker News`,
        publishedAt: hit.created_at,
      }),
    ),
  );
}

/** New repositories gaining stars fast (GitHub search API, no token). */
async function github(
  source: Extract<TopicSource, { type: "github_trending" }>,
  deps: SourceDeps,
): Promise<TrendCandidate[]> {
  const since = new Date(deps.now().getTime() - GITHUB_WINDOW_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const q = [
    `created:>${since}`,
    "stars:>=20",
    ...(source.language ? [`language:${source.language}`] : []),
  ].join(" ");
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=${PER_SOURCE}`;
  const body = (await getJson(
    deps.fetch,
    url,
    { accept: "application/vnd.github+json" },
    deps.signal,
  )) as { items?: unknown };
  return keep(
    list(body.items).map((repo) =>
      candidate(source, {
        title:
          typeof repo.description === "string" && repo.description
            ? `${String(repo.full_name)}: ${repo.description}`
            : repo.full_name,
        url: repo.html_url,
        summary: repo.description,
        signal: `${n(repo.stargazers_count)} stars on GitHub${typeof repo.language === "string" ? ` (${repo.language})` : ""}`,
        publishedAt: repo.created_at,
      }),
    ),
  );
}

/**
 * A subreddit's top posts of the day (public JSON listing); NSFW and pinned
 * posts are left out. Reddit often refuses anonymous requests: the source is
 * then reported as failed, never worked around (#103).
 */
async function reddit(
  source: Extract<TopicSource, { type: "subreddit" }>,
  deps: SourceDeps,
): Promise<TrendCandidate[]> {
  const body = (await getJson(
    deps.fetch,
    `https://www.reddit.com/r/${source.name}/top.json?t=day&limit=${PER_SOURCE}&raw_json=1`,
    {},
    deps.signal,
  ).catch((error: unknown) => {
    // Reddit refuses most requests without an API login (V11-01d, #103).
    if (error instanceof SourceError && /^HTTP (403|429)$/.test(error.message))
      throw new SourceError(
        `${error.message}: Reddit refuses requests without an API login (#103)`,
      );
    throw error;
  })) as { data?: { children?: unknown } };
  return keep(
    list(body.data?.children)
      .map((c) => (c.data ?? {}) as Record<string, unknown>)
      .filter((p) => p.over_18 !== true && p.stickied !== true)
      .map((post) => {
        const permalink = `https://www.reddit.com${typeof post.permalink === "string" ? post.permalink : ""}`;
        return candidate(source, {
          title: typeof post.title === "string" ? decode(post.title) : "",
          url: post.is_self === true ? permalink : post.url,
          summary: typeof post.selftext === "string" ? post.selftext : "",
          signal: `${n(post.score)} upvotes, ${n(post.num_comments)} comments on r/${source.name}`,
          publishedAt:
            n(post.created_utc) > 0 ? n(post.created_utc) * 1000 : undefined,
        });
      }),
  );
}

/** YouTube Data API search: the week's most viewed videos for the query. */
async function youtube(
  source: Extract<TopicSource, { type: "youtube_search" }>,
  deps: SourceDeps,
): Promise<TrendCandidate[]> {
  if (!deps.youtubeApiKey)
    throw new SourceSkipped("YOUTUBE_API_KEY is not set on this worker");
  const after = new Date(deps.now().getTime() - 7 * 86_400_000).toISOString();
  const params = new URLSearchParams({
    part: "snippet",
    type: "video",
    order: "viewCount",
    maxResults: "15",
    q: source.query,
    publishedAfter: after,
    relevanceLanguage: deps.language,
    key: deps.youtubeApiKey,
  });
  const body = (await getJson(
    deps.fetch,
    `https://www.googleapis.com/youtube/v3/search?${params}`,
    {},
    deps.signal,
  )) as { items?: unknown };
  return keep(
    list(body.items).map((item) => {
      const id = (item.id ?? {}) as Record<string, unknown>;
      const snippet = (item.snippet ?? {}) as Record<string, unknown>;
      return candidate(source, {
        title: typeof snippet.title === "string" ? decode(snippet.title) : "",
        url:
          typeof id.videoId === "string"
            ? `https://www.youtube.com/watch?v=${encodeURIComponent(id.videoId)}`
            : "",
        summary: snippet.description,
        signal: `a most-viewed YouTube result for "${source.query}"${typeof snippet.channelTitle === "string" ? ` (${snippet.channelTitle})` : ""}`,
        publishedAt: snippet.publishedAt,
      });
    }),
  );
}

/** An RSS or Atom feed (Product Hunt's own feed is one). */
async function feed(
  source: TopicSource,
  url: string,
  where: string,
  deps: SourceDeps,
): Promise<TrendCandidate[]> {
  const xml = await getText(
    deps.fetch,
    url,
    {
      accept:
        "application/rss+xml, application/atom+xml, application/xml;q=0.9, */*;q=0.5",
    },
    deps.signal,
  );
  const items = parseFeed(xml, 50);
  if (items.length === 0 && !/<(rss|feed|rdf:RDF)[\s>]/.test(xml))
    throw new SourceError("the answer is not an RSS or Atom feed");
  return keep(
    items.map((item) =>
      candidate(source, {
        title: item.title,
        url: item.link,
        summary: item.summary,
        signal: `new ${where}`,
        publishedAt: item.published,
      }),
    ),
  );
}
