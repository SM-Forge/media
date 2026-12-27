import { z } from "zod";
import { BrandKit, CtaKeyword } from "./channel.js";
import { AgentId, Id, Language, Platform } from "./common.js";
import { FinalInput } from "./final.js";
import { ScriptOutput } from "./steps.js";

/** The platforms the pack has a text for. Facebook's comes with V13-3. */
export const PackPlatform = Platform.exclude(["facebook"]);
export type PackPlatform = z.infer<typeof PackPlatform>;

/**
 * PRD FR-PP-1: how long the text pasted on each platform may be, in UTF-16
 * code units (`string.length`), which is never fewer than the characters a
 * platform counts. The hashtags are part of the pasted text, so they count.
 * Instagram and TikTok captions: 2,200. YouTube: a 100-character title and a
 * 5,000-character description.
 */
export const POST_LIMITS = {
  instagram: { caption: 2200 },
  tiktok: { caption: 2200 },
  youtube_shorts: { title: 100, description: 5000 },
} as const;

/** One hashtag set for every platform: Instagram takes at most 5 a post. */
export const HASHTAG_COUNT = { min: 3, max: 5 } as const;

/** The cover title is the `title-card` scene's title. */
export const COVER_TITLE_MAX = 60;

const Hashtag = z
  .string()
  .regex(/^#[\p{L}\p{N}_]+$/u, "a hashtag is # then letters, digits or _");

const Text = z.string().trim().min(1);

/** One post per platform; `null` for a platform the channel does not use (strict structured output wants every key). */
export const Posts = z.strictObject({
  instagram: z.strictObject({ caption: Text }).nullable(),
  tiktok: z.strictObject({ caption: Text }).nullable(),
  youtube_shorts: z.strictObject({ title: Text, description: Text }).nullable(),
});
export type Posts = z.infer<typeof Posts>;

/** What the agent writes: the cover title, one post per platform, the hashtags. */
const PublishTextsShape = z.strictObject({
  coverTitle: Text.max(COVER_TITLE_MAX),
  posts: Posts,
  hashtags: z.array(Hashtag).min(HASHTAG_COUNT.min).max(HASHTAG_COUNT.max),
});
export type PublishTexts = z.infer<typeof PublishTextsShape>;

/** One file of the zip: where it goes and what it holds. */
export interface PackText {
  path: string;
  text: string;
}

/**
 * The paste-ready texts of each platform in the posts, in platform order:
 * a caption (or a description) ends with the hashtags; a title has none.
 */
export function postTexts(
  posts: Posts,
  hashtags: readonly string[],
): {
  platform: PackPlatform;
  field: string;
  limit: number;
  /** What the agent wrote, without the hashtags. */
  body: string;
  file: PackText;
}[] {
  const tags = hashtags.join(" ");
  const withTags = (text: string) => `${text.trim()}\n\n${tags}`;
  const out: ReturnType<typeof postTexts> = [];
  for (const platform of PackPlatform.options) {
    const post = posts[platform];
    if (!post) continue;
    if ("caption" in post)
      out.push({
        platform,
        field: "caption",
        body: post.caption,
        limit: POST_LIMITS[platform as "instagram" | "tiktok"].caption,
        file: { path: `${platform}/caption.txt`, text: withTags(post.caption) },
      });
    else {
      out.push({
        platform,
        field: "title",
        body: post.title,
        limit: POST_LIMITS.youtube_shorts.title,
        file: { path: `${platform}/title.txt`, text: post.title.trim() },
      });
      out.push({
        platform,
        field: "description",
        body: post.description,
        limit: POST_LIMITS.youtube_shorts.description,
        file: {
          path: `${platform}/description.txt`,
          text: withTags(post.description),
        },
      });
    }
  }
  return out;
}

/**
 * The posts with the credits their sounds' licences ask for, under each text
 * that has room for them. An answer to a change may hold them already.
 */
export function withCredits(
  posts: Posts,
  hashtags: readonly string[],
  credits: readonly string[],
): Posts {
  if (credits.length === 0) return posts;
  const lines = credits.map((c) => c.replaceAll(/[<>]/g, "")).join("\n");
  const tags = hashtags.join(" ").length + 2;
  const add = (text: string, limit: number) =>
    text.includes(lines)
      ? text
      : `${text.trim().slice(0, limit - tags - lines.length - 2)}\n\n${lines}`;
  const { instagram, tiktok, youtube_shorts: youtube } = posts;
  return {
    instagram: instagram && {
      caption: add(instagram.caption, POST_LIMITS.instagram.caption),
    },
    tiktok: tiktok && {
      caption: add(tiktok.caption, POST_LIMITS.tiktok.caption),
    },
    youtube_shorts: youtube && {
      ...youtube,
      description: add(
        youtube.description,
        POST_LIMITS.youtube_shorts.description,
      ),
    },
  };
}

/** The keyword as a word of its own, in any case, and not as a hashtag. */
function namesKeyword(text: string, keyword: string): boolean {
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `(?<![\\p{L}\\p{N}_#])${escaped}(?![\\p{L}\\p{N}_])`,
    "iu",
  ).test(text);
}

/** The rules every set of texts must meet, whatever the channel. */
function textIssues(
  t: PublishTexts,
  ctaKeyword: string | null,
): { path: (string | number)[]; message: string }[] {
  const issues: ReturnType<typeof textIssues> = [];
  const seen = new Set<string>();
  t.hashtags.forEach((tag, i) => {
    if (seen.has(tag.toLowerCase()))
      issues.push({
        path: ["hashtags", i],
        message: `the hashtag ${tag} is repeated`,
      });
    seen.add(tag.toLowerCase());
  });
  for (const { platform, field, limit, body, file } of postTexts(
    t.posts,
    t.hashtags,
  )) {
    if (file.text.length > limit)
      issues.push({
        path: ["posts", platform, field],
        message: `the ${platform} ${field} is ${file.text.length} characters${field === "title" ? "" : " with the hashtags"}; at most ${limit}`,
      });
    if (platform === "youtube_shorts" && /[<>]/.test(file.text))
      issues.push({
        path: ["posts", platform, field],
        message: `the youtube_shorts ${field} has < or >, which YouTube refuses`,
      });
    if (
      ctaKeyword !== null &&
      field !== "title" &&
      !namesKeyword(body, ctaKeyword)
    )
      issues.push({
        path: ["posts", platform, field],
        message: `the ${platform} ${field} must name the CTA keyword ${ctaKeyword}`,
      });
  }
  return issues;
}

/**
 * TRD §7 `publish_pack`: what the Studio sends. The MP4 is not in it: the
 * pack goes next to the final video, never with it (FR-PP-1).
 */
export const PublishPackInput = z.strictObject({
  language: Language,
  title: z.string().min(1),
  script: ScriptOutput,
  platforms: z.array(PackPlatform).min(1),
  /** Null when the script asks for no keyword (FR-SC-5). */
  ctaKeyword: CtaKeyword.nullable(),
  styleMd: z.string(),
  agentOrder: z.array(AgentId).min(1),
  brandKit: BrandKit,
  zone: FinalInput.shape.zone,
  comment: z.string().min(1).nullable(),
  /** Who the licences of its sounds ask to name (FR-SD-5). */
  credits: z.array(z.string()).default([]),
  /**
   * V12-99: the chosen thumbnail is the cover. Left out for a plain title
   * card, which the job draws itself; an older worker knows only that.
   */
  cover: z.strictObject({ pngAssetId: Id, jpegAssetId: Id }).optional(),
  /**
   * V12-99: only the cover is new. The texts are those of the pack before, so
   * no agent writes; `approved` when the owner's gate was passed with them.
   * A worker that takes a cover takes this too.
   */
  kept: z
    .strictObject({ approved: z.boolean(), texts: PublishTextsShape })
    .optional(),
});
export type PublishPackInput = z.infer<typeof PublishPackInput>;

/** The agent's answer for this input: a post for each of the channel's platforms, and no other. */
export function publishTextsFor(
  input: Pick<PublishPackInput, "platforms" | "ctaKeyword">,
) {
  return PublishTextsShape.superRefine((t, ctx) => {
    for (const p of PackPlatform.options) {
      const wanted = input.platforms.includes(p);
      if (wanted && !t.posts[p])
        ctx.addIssue({
          code: "custom",
          path: ["posts", p],
          message: `a post for ${p} is missing`,
        });
      if (!wanted && t.posts[p])
        ctx.addIssue({
          code: "custom",
          path: ["posts", p],
          message: `${p} is not one of the channel's platforms`,
        });
    }
    for (const issue of textIssues(t, input.ctaKeyword))
      ctx.addIssue({ code: "custom", ...issue });
  });
}

/** PRD FR-PP-1: the zip holds the cover (a chosen thumbnail as JPEG too), the texts, the hashtags and the CTA keyword, if any; never the MP4. */
export const PublishPackOutput = z
  .strictObject({
    ...PublishTextsShape.shape,
    zipAssetId: Id,
    coverAssetId: Id,
    ctaKeyword: CtaKeyword.nullable(),
  })
  .superRefine((o, ctx) => {
    if (Object.values(o.posts).every((p) => p === null))
      ctx.addIssue({
        code: "custom",
        path: ["posts"],
        message: "the pack has no post",
      });
    for (const issue of textIssues(o, o.ctaKeyword))
      ctx.addIssue({ code: "custom", ...issue });
  });
export type PublishPackOutput = z.infer<typeof PublishPackOutput>;

/**
 * Every file of the zip but the cover, from the output: what the owner
 * pastes on each platform, the hashtags and the CTA keyword, if any.
 */
export function packTexts(
  o: Pick<PublishPackOutput, "posts" | "hashtags" | "ctaKeyword">,
): PackText[] {
  return [
    ...postTexts(o.posts, o.hashtags).map((p) => p.file),
    { path: "hashtags.txt", text: o.hashtags.join(" ") },
    ...(o.ctaKeyword === null ? [] : [{ path: "cta.txt", text: o.ctaKeyword }]),
  ];
}
