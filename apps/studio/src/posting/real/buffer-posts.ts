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
  text: z.string(),
  externalLink: z.string().nullish(),
  error: z.object({ message: z.string() }).nullish(),
  channel: z.object({
    timezone: z.string(),
    externalLink: z.string().nullish(),
  }),
  assets: z.array(z.object({ id: z.string().nullish() })),
});
type Post = z.infer<typeof Post>;
const POST = `id channelId status text externalLink error { message }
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
/**
 * The account is in it: it tells whose film it is without asking. `draft:` is
 * the same film once a draft of it was tried: there can be one that nobody named.
 */
const triedRef = (channel: string, id: string) => `draft:${channel}:${id}`;
const filmOf = (ref: string | null) =>
  /^(film|draft):([\w-]+):([\w-]+)$/.exec(ref ?? "");
const postOf = (ref: string | null) => /^post:([\w-]+)$/.exec(ref ?? "")?.[1];

/**
 * How a draft whose answer got lost is known again: each film goes there once, and
 * the owner's own post with that film does not say this. `publish` replaces it.
 */
const markOf = (film: string) => `studio-draft:${film}`;
const Done = z.object({ __typename: z.literal("PostActionSuccess") });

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

  /** The film, our drafts of it, and a post that shows it already, whoever made that. */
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
    const its = (posts.edges ?? [])
      .map(({ node }) => node)
      .filter(
        (p) =>
          p.channelId === who.externalId && p.assets.some((a) => a.id === id),
      );
    return {
      film: assets.edges.find(({ node }) => node.id === id)?.node,
      ours: its.filter((p) => p.text.includes(markOf(id))),
      out: its.find(isOut),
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
            text: `Hidden draft of the Studio. Its text comes at its hour. ${markOf(film)}`,
            assets: [videoOf(film)],
          },
        },
        z.object({
          createPost: Done.extend({
            post: z.object({ id: z.string().min(1) }),
          }),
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

  async function edit(who: Who, post: Post, caption: string, ai: boolean) {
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
      z.object({ editPost: Done }),
    );
  }

  const publishNow = (who: Who, id: string) =>
    ask(
      who,
      `mutation Publish($input: PublishPostNowInput!) {
      publishPostNow(input:$input) { __typename }
    }`,
      { input: { id } },
      // Anything else is no answer: it may be out, so it is looked at.
      z.object({ publishPostNow: Done }),
    );

  /** Only a draft: what the owner planned or sent in Buffer is theirs. */
  async function remove(who: Who, post: Post): Promise<string | null> {
    if (post.channelId !== who.externalId) throw no("refused");
    // One that failed stays there with its reason, and does not go out by itself.
    if (post.status === "error") return null;
    if (post.status !== "draft") return postRef(post.id);
    await ask(
      who,
      `mutation Delete($input: DeletePostInput!) {
      deletePost(input:$input) { __typename }
    }`,
      { input: { id: post.id } },
      z.object({
        deletePost: z.object({ __typename: z.literal("DeletePostSuccess") }),
      }),
    ).catch((error: unknown) => {
      if (codeOf(error) !== "NOT_FOUND") throw error;
    });
    return null;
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

    async look(who, { ref }, keep) {
      const [, , channel, asset] = filmOf(ref) ?? [];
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
      const { film, ours, out } = await readFilm(who, asset);
      // Whatever became of it since, `publish` looks at it before anything else.
      if (ours[0]) return { state: "ready", ref: postRef(ours[0].id) };
      if (out) return lookOf(who, out);
      switch (film?.status) {
        case undefined:
          return { state: "gone" };
        case "processing":
          return { state: "waiting" };
        case "failed":
          return { state: "refused", problem: "film_refused" };
        case "ready":
          // From here on there can be a draft that nobody can name.
          await keep?.(triedRef(who.externalId, asset));
          return draft(who, asset);
      }
    },

    async publish(who, ref, { texts, aiLabel }, { still, again } = {}) {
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
      // Out, failed, or the owner did something with it in Buffer: a look says
      // which. One that failed is sent again only on the owner's word.
      if (post.status !== "draft" && !(again && post.status === "error"))
        return;
      if (dailyPostingLimits.some((l) => l.isAtLimit))
        throw no("limit", nextDay(post.channel.timezone, now()));
      try {
        await edit(who, post, texts.caption ?? "", aiLabel);
        // The owner may have said no meanwhile: after this nobody can.
        if (still && !(await still())) return "cancelled";
        await publishNow(who, id);
      } catch (error) {
        if (codeOf(error) !== "UnauthorizedError") throw error;
        // "Already sending or sent", and no word on the key. Whatever goes
        // wrong now, it may be out.
        const its = await readPost(who, id).catch(() => {
          throw no("no_answer");
        });
        if (its.status === "draft") throw no("refused");
      }
    },

    async discard(who, ref) {
      const [, kind, , asset] = filmOf(ref) ?? [];
      const id = postOf(ref);
      if (id) {
        const post = await readPost(who, id).catch((error: unknown) => {
          if (codeOf(error) !== "NOT_FOUND") throw error;
        });
        return post ? remove(who, post) : null;
      }
      // A film without a post is deleted by Buffer after seven days.
      if (!asset || kind === "film") return null;
      const { ours } = await readFilm(who, asset);
      // It was tried, and the list does not show it: that is no proof.
      if (ours.length === 0) throw no("no_answer");
      let left: string | null = null;
      for (const post of ours) left = (await remove(who, post)) ?? left;
      return left;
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
    case "draft":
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
    // `scheduled` and `needs_approval`: the owner did that in Buffer, and it
    // may go out from there. They are asked.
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
 * Buffer gives a sentence and no code. A refused post is sent once more, as a new
 * one: so only words that clearly say that TikTok did not take it count. With all
 * others it may be out, and the owner looks.
 */
function errorOf(message: string): PostLook {
  const problem =
    !UNSURE.test(message) &&
    REFUSED.find(([words]) => words.test(message))?.[1];
  return problem ? { state: "refused", problem } : { state: "unknown" };
}
const UNSURE =
  /\b(may|might|maybe|possibly|unknown|unclear|confirm\w*|check|connection|network|gateway|server|deadline|time|timed|time-?out|took|already)\b/i;
const REFUSED: [RegExp, PlatformProblem][] = [
  [/\breached\b.*\b(posting|daily) limit\b/i, "limit"],
  [/\bplease (reconnect|re-?authori[sz]e)\b/i, "account_refused"],
  [
    /\b(caption|text|hashtags?) (is|are|was|were) (not allowed|not supported|too long|rejected)\b/i,
    "text_refused",
  ],
  [
    /\bvideo( \w+)? (is|was) (not supported|unsupported|too long|too short|too large|rejected)\b/i,
    "film_refused",
  ],
  [/\btiktok (rejected|declined) (the|this|your) (post|video)\b/i, "refused"],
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
