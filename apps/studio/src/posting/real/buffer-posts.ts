import { PLATFORM_CAN, type PlatformProblem } from "@media/schema";
import { z } from "zod";
import {
  PlatformError,
  type PlatformPart,
  type PostLook,
  type Who,
} from "../platform.js";
import { bufferAccess, BufferRefusal, type BufferClient } from "./buffer.js";
import { isOk, read, request, retryAt, type Fetch } from "./http.js";

// TikTok's posts through Buffer (ADR-M33), from its guides "Hosting Media" and
// "Posts & Scheduling" and its schema, read 2026-12-30. The film goes there
// first (`film:`), then a hidden draft (`post:`), and only `publishPostNow` on
// that same draft shows it to anybody.

/**
 * The frame that is the cover. The words of an opening scene come one after
 * another: the last of four, with the slowest entrance, stands 2.2 s in
 * (`big-words`: 0.12 + 3 × 0.4 + 0.9 s). A hook of the 5 to 8 words we ask for is
 * still on screen then: a scene stays 0.6 s after its last word landed.
 */
export const COVER_MS = 2_250;
/** Buffer holds the answer this long while it fetches the film: half of a call's time. */
const FETCH_SECONDS = 15;
const HOUR = 3_600_000;

const Film = z.object({
  id: z.string(),
  status: z.enum(["ready", "processing", "failed"]).catch("processing"),
});
const Post = z.object({
  id: z.string().min(1),
  channelId: z.string(),
  status: z.string(),
  externalLink: z.string().nullish(),
  error: z.object({ message: z.string() }).nullish(),
  channel: z.object({
    timezone: z.string(),
    externalLink: z.string().nullish(),
  }),
  assets: z.array(z.object({ id: z.string().nullish() })),
});
type Post = z.infer<typeof Post>;
const POST = `id channelId status externalLink error { message }
  channel { timezone externalLink } assets { id }`;
/** Every state: one that is missing here would get a second draft. */
const STATUSES = [
  "draft",
  "needs_approval",
  "scheduled",
  "sending",
  "sent",
  "error",
];

const filmRef = (channel: string, id: string) => `film:${channel}:${id}`;
const postRef = (id: string) => `post:${id}`;
/** The account is in it: it tells whose film it is without asking. */
const filmOf = (ref: string | null) =>
  /^film:([\w-]+):([\w-]+)$/.exec(ref ?? "");
const postOf = (ref: string | null) => /^post:([\w-]+)$/.exec(ref ?? "")?.[1];

const no = (problem: PlatformProblem, at: Date | null = null) =>
  new PlatformError("tiktok", problem, at);
const codeOf = (error: unknown) =>
  error instanceof BufferRefusal ? error.code : undefined;

export function bufferPosts(
  client: BufferClient,
  fetchImpl: Fetch,
  now: () => number,
): Required<Pick<PlatformPart, "start" | "look" | "publish" | "discard">> {
  async function ask<T extends z.ZodType>(
    who: Who,
    query: string,
    variables: Record<string, unknown>,
    schema: T,
  ): Promise<z.infer<T>> {
    const { key } = bufferAccess(who.secret);
    try {
      return (await client.query(key, query, variables, schema, who.signal))
        .data;
    } catch (error) {
      // The key was made without this permission: only another key has it.
      if (["FORBIDDEN", "INSUFFICIENT_SCOPE"].includes(codeOf(error) ?? ""))
        throw no("sign_in");
      if (error instanceof PlatformError && error.problem === "limit")
        throw no("limit", error.retryAt ?? new Date(now() + HOUR));
      throw error;
    }
  }

  const readPost = async (who: Who, id: string) =>
    (
      await ask(
        who,
        `query Post($id: PostId!) { post(input:{id:$id}) { ${POST} } }`,
        { id },
        z.object({ post: Post }),
      )
    ).post;

  /** The film, and the post that has it already: the answer to its draft can have got lost. */
  async function readFilm(who: Who, id: string) {
    const { organizationId } = bufferAccess(who.secret);
    const { assets, posts } = await ask(
      who,
      `query Film($assets: AssetsInput!, $posts: PostsInput!) {
      assets(input:$assets) { edges { node { id status } } }
      posts(input:$posts,first:20) { edges { node { ${POST} } } }
    }`,
      {
        assets: { organizationId, ids: [id] },
        posts: {
          organizationId,
          filter: { channelIds: [who.externalId], status: STATUSES },
          sort: [{ field: "createdAt", direction: "desc" }],
        },
      },
      z.object({
        assets: z.object({ edges: z.array(z.object({ node: Film })) }),
        posts: z.object({
          edges: z.array(z.object({ node: Post })).nullable(),
        }),
      }),
    );
    return {
      film: assets.edges.find(({ node }) => node.id === id)?.node,
      post: posts.edges?.find(({ node }) =>
        node.assets.some((a) => a.id === id),
      )?.node,
    };
  }

  /** Seen by nobody: a draft goes out only when it is told to. */
  async function draft(who: Who, film: string): Promise<PostLook> {
    try {
      const { createPost } = await ask(
        who,
        `mutation Draft($input: CreatePostInput!) {
        createPost(input:$input) {
          __typename
          ... on PostActionSuccess { post { id } }
          ... on LimitReachedError { usageLimit { resetsAt } }
        }
      }`,
        {
          input: {
            channelId: who.externalId,
            // Without `saveToDraft` this would be a public post.
            saveToDraft: true,
            mode: "addToQueue",
            schedulingType: "automatic",
            assets: [videoOf(film)],
          },
        },
        z.object({
          createPost: z.object({ post: z.object({ id: z.string().min(1) }) }),
        }),
      );
      return { state: "ready", ref: postRef(createPost.post.id) };
    } catch (error) {
      if (codeOf(error) === "UnauthorizedError") throw no("account_refused");
      if (error instanceof PlatformError && error.problem === "refused")
        return { state: "refused", problem: "refused" };
      throw error;
    }
  }

  async function publish(who: Who, post: Post, caption: string, ai: boolean) {
    const film = post.assets[0]?.id;
    await ask(
      who,
      `mutation Edit($input: EditPostInput!) {
      editPost(input:$input) {
        __typename
        ... on LimitReachedError { usageLimit { resetsAt } }
      }
    }`,
      {
        input: {
          id: post.id,
          saveToDraft: true,
          schedulingType: "automatic",
          text: caption,
          metadata: { tiktok: { isAiGenerated: ai } },
          // Left out, the draft keeps the film it has.
          ...(film && { assets: [videoOf(film)] }),
        },
      },
      z.object({ editPost: z.unknown() }),
    );
    await ask(
      who,
      `mutation Publish($input: PublishPostNowInput!) {
      publishPostNow(input:$input) { __typename }
    }`,
      { input: { id: post.id } },
      z.object({ publishPostNow: z.unknown() }),
    );
  }

  return {
    async start(who, item) {
      if (
        (item.texts.caption ?? "").length > PLATFORM_CAN.tiktok.texts.caption!
      )
        throw no("text_refused");
      const { key, organizationId } = bufferAccess(who.secret);
      const answer = await request(fetchImpl, "tiktok", {
        url: "https://uploads.buffer.com/uploads/url",
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          Prefer: `wait=${FETCH_SECONDS}`,
        },
        body: JSON.stringify({
          url: item.film.url,
          metadata: { filename: "film.mp4", organizationId },
        }),
        signal: who.signal,
      });
      switch (answer.status) {
        // 403: without `assets:write`, or not for this organization.
        case 401:
        case 403:
          throw no("sign_in");
        case 413:
        case 415:
        case 422:
          throw no("film_refused");
        case 429:
          throw no("limit", retryAt(answer, now(), HOUR));
        case 400:
          throw no("refused");
      }
      if (!isOk(answer)) throw no("no_answer");
      const { id } = read("tiktok", Film, answer.body);
      return { ref: filmRef(who.externalId, id), upload: null };
    },

    async look(who, { ref }) {
      const [, channel, asset] = filmOf(ref) ?? [];
      const id = postOf(ref);
      if (id) {
        try {
          return lookOf(who, await readPost(who, id));
        } catch (error) {
          if (codeOf(error) !== "NOT_FOUND") throw error;
        }
      }
      if (!asset || channel !== who.externalId) {
        // Gone, or this key does not reach the account any more: that is asked first.
        await client.account(who);
        return { state: "gone" };
      }
      const { film, post } = await readFilm(who, asset);
      if (post) return lookOf(who, post);
      switch (film?.status) {
        case undefined:
          return { state: "gone" };
        case "processing":
          return { state: "waiting" };
        case "failed":
          return { state: "refused", problem: "film_refused" };
        case "ready":
          return draft(who, asset);
      }
    },

    async publish(who, ref, { texts, aiLabel }) {
      const id = postOf(ref);
      if (!id) {
        await client.account(who);
        throw no("refused");
      }
      const { post, dailyPostingLimits } = await ask(
        who,
        `query Ready($id: PostId!, $limits: DailyPostingLimitsInput!) {
        post(input:{id:$id}) { ${POST} }
        dailyPostingLimits(input:$limits) { isAtLimit }
      }`,
        { id, limits: { channelIds: [who.externalId] } },
        z.object({
          post: Post,
          dailyPostingLimits: z.array(z.object({ isAtLimit: z.boolean() })),
        }),
      ).catch((error: unknown) => {
        // Nothing is made in its place: a look says whether it is gone.
        throw codeOf(error) === "NOT_FOUND" ? no("refused") : error;
      });
      if (post.channelId !== who.externalId) throw no("refused");
      if (isOut(post)) return;
      if (post.status === "error") throw no("refused");
      if (dailyPostingLimits.some((l) => l.isAtLimit))
        throw no("limit", nextDay(post.channel.timezone, now()));
      try {
        await publish(who, post, texts.caption ?? "", aiLabel);
      } catch (error) {
        if (codeOf(error) !== "UnauthorizedError") throw error;
        // "Already sending or sent", and no word on the key. Whatever goes
        // wrong now, it may be out.
        const its = await readPost(who, id).catch(() => {
          throw no("no_answer");
        });
        if (!isOut(its)) throw no("refused");
      }
    },

    async discard(who, ref) {
      const [, , asset] = filmOf(ref) ?? [];
      const id = asset ? (await readFilm(who, asset)).post?.id : postOf(ref);
      // A film without a post is deleted by Buffer after seven days.
      if (!id) return;
      await ask(
        who,
        `mutation Delete($input: DeletePostInput!) {
        deletePost(input:$input) { __typename }
      }`,
        { input: { id } },
        z.object({ deletePost: z.unknown() }),
      ).catch((error: unknown) => {
        if (codeOf(error) !== "NOT_FOUND") throw error;
      });
    },
  };
}

const videoOf = (id: string) => ({
  video: { id, metadata: { thumbnailOffset: COVER_MS } },
});
const isOut = ({ status }: Post) => status === "sending" || status === "sent";

function lookOf(who: Who, post: Post): PostLook {
  if (post.channelId !== who.externalId) return { state: "gone" };
  const ref = postRef(post.id);
  switch (post.status) {
    // `scheduled`: the owner gave it an hour in Buffer. `publish` still sends this one.
    case "draft":
    case "needs_approval":
    case "scheduled":
      return { state: "ready", ref };
    case "sending":
      return { state: "waiting" };
    case "sent":
      return {
        state: "online",
        ref,
        link:
          publicLink(post.externalLink) ??
          publicLink(post.channel.externalLink) ??
          "https://www.tiktok.com/",
      };
    case "error":
      return errorOf(post.error?.message ?? "");
    default:
      return { state: "unknown" };
  }
}

/** As the public opens it: Buffer adds words of its own to count visits. */
function publicLink(link: string | null | undefined): string | undefined {
  const url = link && URL.canParse(link) ? new URL(link) : undefined;
  if (url?.protocol !== "https:") return undefined;
  for (const name of [...url.searchParams.keys()])
    if (name.startsWith("utm_")) url.searchParams.delete(name);
  return url.href;
}

/**
 * Buffer gives a sentence and no code, so its words only choose from our list.
 * One that ran out of time may have been posted all the same: the owner looks.
 */
function errorOf(message: string): PostLook {
  if (/timed? ?-?out|may (already )?(have|be)|took too long/i.test(message))
    return { state: "unknown" };
  const problem = PROBLEMS.find(([words]) => words.test(message))?.[1];
  return { state: "refused", problem: problem ?? "refused" };
}
const PROBLEMS: [RegExp, PlatformProblem][] = [
  [/limit|too many|quota|spam/i, "limit"],
  [/reconnect|authori[sz]|permission|disconnected|expired/i, "account_refused"],
  [/caption|text|hashtag/i, "text_refused"],
  [/video|file|format|duration|resolution|frame/i, "film_refused"],
];

/** The day of the limit is the one of the account's own clock there. */
function nextDay(timeZone: string, now: number): Date {
  try {
    const [h, m, s] = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      timeStyle: "medium",
    })
      .format(now)
      .split(":")
      .map(Number);
    return new Date(now + 24 * HOUR - (h! * 3600 + m! * 60 + s!) * 1000);
  } catch {
    return new Date(now + HOUR);
  }
}
