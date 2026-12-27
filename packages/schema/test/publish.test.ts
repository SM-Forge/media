import { describe, expect, test } from "vitest";
import {
  FILE_STEPS,
  isEditable,
  PackTextsAction,
  packTexts,
  POST_LIMITS,
  postTexts,
  PublishPackOutput,
  publishTextsFor,
  savedPosts,
  STEP_KINDS,
  withCredits,
  type PublishTexts,
} from "../src/index.js";

// V1-21 Done when: zip contents and text limits tested (PRD FR-PP-1).

const uuid = (n: number) =>
  `6f1c1b7e-0000-4000-8000-${String(n).padStart(12, "0")}`;

const tags = ["#git", "#dev_tips", "#terminal"];
const texts = (over: Partial<PublishTexts> = {}): PublishTexts => ({
  coverTitle: "Three git aliases",
  posts: {
    instagram: { caption: "Three aliases that save hours. Comment GIT." },
    tiktok: { caption: "Comment GIT for the aliases" },
    youtube_shorts: {
      title: "Three git aliases that save hours",
      description: "The aliases from the video. Comment GIT for the list.",
    },
  },
  hashtags: tags,
  ...over,
});
const all = { platforms: ["instagram", "tiktok", "youtube_shorts"] as const };
const forAll = publishTextsFor({
  ...all,
  platforms: [...all.platforms],
  ctaKeyword: "GIT",
});
const messages = (r: { error?: { issues: { message: string }[] } }) =>
  r.error?.issues.map((i) => i.message) ?? [];

describe("post texts (FR-PP-1)", () => {
  test("a caption or description ends with the hashtags; a title has none", () => {
    expect(postTexts(texts().posts, tags).map((p) => p.file)).toEqual([
      {
        path: "instagram/caption.txt",
        text: "Three aliases that save hours. Comment GIT.\n\n#git #dev_tips #terminal",
      },
      {
        path: "tiktok/caption.txt",
        text: "Comment GIT for the aliases\n\n#git #dev_tips #terminal",
      },
      {
        path: "youtube_shorts/title.txt",
        text: "Three git aliases that save hours",
      },
      {
        path: "youtube_shorts/description.txt",
        text: "The aliases from the video. Comment GIT for the list.\n\n#git #dev_tips #terminal",
      },
    ]);
  });

  test("the zip texts: each post, the hashtags and the CTA keyword; never the MP4", () => {
    const files = packTexts({ ...texts(), ctaKeyword: "GIT" });
    expect(files.map((f) => f.path)).toEqual([
      "instagram/caption.txt",
      "tiktok/caption.txt",
      "youtube_shorts/title.txt",
      "youtube_shorts/description.txt",
      "hashtags.txt",
      "cta.txt",
    ]);
    expect(files.at(-2)!.text).toBe("#git #dev_tips #terminal");
    expect(files.at(-1)!.text).toBe("GIT");
    expect(files.some((f) => /\.mp4$/i.test(f.path))).toBe(false);
  });

  test("a post is within its limit, hashtags included", () => {
    const tail = `\n\n${tags.join(" ")}`.length;
    const caption = (n: number) => `GIT ${"x".repeat(n - 4)}`;
    const atLimit = caption(POST_LIMITS.instagram.caption - tail);
    const ok = texts({
      posts: { ...texts().posts, instagram: { caption: atLimit } },
    });
    expect(forAll.safeParse(ok).success).toBe(true);
    const over = texts({
      posts: { ...texts().posts, instagram: { caption: `${atLimit}y` } },
    });
    expect(messages(forAll.safeParse(over))).toEqual([
      "the instagram caption is 2201 characters with the hashtags; at most 2200",
    ]);
  });

  test("the credits come under each text, once, and it stays within its limit (FR-SD-5)", () => {
    const { posts } = texts();
    expect(withCredits(posts, tags, [])).toBe(posts);
    const credits = ["Sound: “Door” <1>, Ann", "Sound: “Rain”, Bo"];
    const lines = "Sound: “Door” 1, Ann\nSound: “Rain”, Bo";
    const named = withCredits(posts, tags, credits);
    expect(named.tiktok!.caption).toBe(
      `Comment GIT for the aliases\n\n${lines}`,
    );
    expect(named.youtube_shorts).toEqual({
      title: posts.youtube_shorts!.title,
      description: `${posts.youtube_shorts!.description}\n\n${lines}`,
    });
    expect(withCredits(named, tags, credits)).toEqual(named);
    const long = withCredits(
      {
        instagram: { caption: "x".repeat(2_180) },
        tiktok: null,
        youtube_shorts: null,
      },
      tags,
      credits,
    );
    expect(postTexts(long, tags)[0]!.file.text).toHaveLength(
      POST_LIMITS.instagram.caption,
    );
    expect(long.instagram!.caption.endsWith(lines)).toBe(true);
  });

  test("each platform has its own limits", () => {
    const r = forAll.safeParse(
      texts({
        posts: {
          ...texts().posts,
          tiktok: { caption: `GIT ${"t".repeat(2200)}` },
          youtube_shorts: {
            title: "T".repeat(POST_LIMITS.youtube_shorts.title + 1),
            description: `GIT ${"d".repeat(POST_LIMITS.youtube_shorts.description)}`,
          },
        },
      }),
    );
    expect(messages(r)).toEqual([
      expect.stringMatching(
        /^the tiktok caption is \d+ characters with the hashtags; at most 2200$/,
      ),
      "the youtube_shorts title is 101 characters; at most 100",
      expect.stringMatching(
        /^the youtube_shorts description is \d+ characters with the hashtags; at most 5000$/,
      ),
    ]);
  });

  test("YouTube refuses < and > in a title or description", () => {
    const r = forAll.safeParse(
      texts({
        posts: {
          ...texts().posts,
          youtube_shorts: {
            title: "git <3",
            description: "Comment GIT -> get the list",
          },
        },
      }),
    );
    expect(messages(r)).toEqual([
      "the youtube_shorts title has < or >, which YouTube refuses",
      "the youtube_shorts description has < or >, which YouTube refuses",
    ]);
  });

  test("every caption and description names the CTA keyword, in any case", () => {
    const r = forAll.safeParse(
      texts({
        posts: {
          ...texts().posts,
          instagram: { caption: "Comment git below" },
          tiktok: { caption: "Follow for more" },
          youtube_shorts: {
            title: "Git aliases",
            description: "Comment GITHUB, or see #GIT",
          },
        },
      }),
    );
    expect(messages(r)).toEqual([
      "the tiktok caption must name the CTA keyword GIT",
      "the youtube_shorts description must name the CTA keyword GIT",
    ]);
  });

  test("a video that asks for no keyword needs none in its texts, and its zip has no cta.txt", () => {
    const plain = texts({
      posts: {
        instagram: { caption: "Which one would you type first?" },
        tiktok: null,
        youtube_shorts: null,
      },
    });
    expect(
      publishTextsFor({
        platforms: ["instagram"],
        ctaKeyword: null,
      }).safeParse(plain).success,
    ).toBe(true);
    expect(
      packTexts({ ...plain, ctaKeyword: null }).map((f) => f.path),
    ).toEqual(["instagram/caption.txt", "hashtags.txt"]);
  });

  test("3–5 different hashtags, each # then letters, digits or _", () => {
    expect(
      forAll.safeParse(texts({ hashtags: ["#git", "#dev"] })).success,
    ).toBe(false);
    expect(
      forAll.safeParse(
        texts({ hashtags: ["#a", "#b", "#c", "#d", "#e", "#f"] }),
      ).success,
    ).toBe(false);
    expect(
      forAll.safeParse(texts({ hashtags: ["#git", "#dev tips", "#x"] }))
        .success,
    ).toBe(false);
    expect(
      forAll.safeParse(texts({ hashtags: ["#développeur", "#git", "#x_1"] }))
        .success,
    ).toBe(true);
    expect(
      messages(forAll.safeParse(texts({ hashtags: ["#git", "#Git", "#dev"] }))),
    ).toContain("the hashtag #Git is repeated");
  });

  test("a post for each of the channel's platforms, and no other", () => {
    const tiktokOnly = publishTextsFor({
      platforms: ["tiktok", "youtube_shorts"],
      ctaKeyword: "GIT",
    });
    expect(
      messages(
        tiktokOnly.safeParse(
          texts({ posts: { ...texts().posts, youtube_shorts: null } }),
        ),
      ),
    ).toEqual([
      "instagram is not one of the channel's platforms",
      "a post for youtube_shorts is missing",
    ]);
  });

  test("the cover title fits the title card", () => {
    expect(
      forAll.safeParse(texts({ coverTitle: "x".repeat(61) })).success,
    ).toBe(false);
  });
});

describe("PublishPackOutput", () => {
  const output = {
    ...texts(),
    ctaKeyword: "GIT",
    zipAssetId: uuid(1),
    coverAssetId: uuid(2),
  };
  test("the stored output meets the same text rules", () => {
    expect(PublishPackOutput.safeParse(output).success).toBe(true);
    expect(
      messages(
        PublishPackOutput.safeParse({
          ...output,
          posts: { ...output.posts, tiktok: { caption: "no keyword" } },
        }),
      ),
    ).toEqual(["the tiktok caption must name the CTA keyword GIT"]);
  });
  test("a pack with no post, or with the MP4, is refused", () => {
    expect(
      messages(
        PublishPackOutput.safeParse({
          ...output,
          posts: { instagram: null, tiktok: null, youtube_shorts: null },
        }),
      ),
    ).toEqual(["the pack has no post"]);
    expect(
      PublishPackOutput.safeParse({ ...output, videoAssetId: uuid(3) }).success,
    ).toBe(false);
  });
});

test("the thumbnail, final and publish-pack outputs describe files, so only they are not editable", () => {
  expect([...FILE_STEPS]).toEqual(["thumbnail", "final", "publish_pack"]);
  expect(STEP_KINDS.filter((k) => !isEditable(k))).toEqual(
    STEP_KINDS.filter((k) => FILE_STEPS.has(k)),
  );
});

describe("Facebook's own text (V13-3, FR-PP-2)", () => {
  const facebook = { text: "A note for people who follow the Page. GIT" };
  const both = { ...texts().posts, tiktok: null, youtube_shorts: null };
  const asked = (over: object = {}) =>
    publishTextsFor({
      platforms: ["instagram", "facebook"],
      ctaKeyword: "GIT",
      ...over,
    });

  test("it has no hashtags and no limit, and is a file of the zip", () => {
    const posts = { ...both, facebook: { text: "x".repeat(9000) } };
    const text = postTexts(posts, tags).find((t) => t.platform === "facebook")!;
    expect(text).toMatchObject({ field: "text", limit: null, tail: "" });
    expect(text.file).toEqual({
      path: "facebook/text.txt",
      text: "x".repeat(9000),
    });
    expect(withCredits(posts, tags, ["Sound: “Rain”, Bo"]).facebook!.text).toBe(
      `${"x".repeat(9000)}\n\nSound: “Rain”, Bo`,
    );
  });

  test("an answer for a channel that posts there needs one, in its own words", () => {
    expect(messages(asked().safeParse(texts({ posts: both })))).toEqual([
      "a post for facebook is missing",
    ]);
    const ok = texts({ posts: { ...both, facebook } });
    expect(asked().safeParse(ok).success).toBe(true);
    const copy = {
      ...both,
      facebook: { text: ` ${both.instagram!.caption.toUpperCase()}\nMore` },
    };
    expect(messages(asked().safeParse(texts({ posts: copy })))).toEqual([
      expect.stringContaining("opens with the line of the instagram caption"),
    ]);
  });

  test("asked for one text only, an answer has that one, and it is no copy either", () => {
    const kept = { approved: true, texts: texts({ posts: both }) };
    const only = asked({ write: ["facebook"], kept });
    const alone = { ...both, instagram: null };
    expect(
      only.safeParse(texts({ posts: { ...alone, facebook } })).success,
    ).toBe(true);
    expect(
      messages(
        only.safeParse(
          texts({
            posts: { ...both, facebook: { text: both.instagram!.caption } },
          }),
        ),
      ),
    ).toEqual([
      expect.stringContaining("opens with the line"),
      "the text for instagram stays as it is: answer null",
    ]);
  });

  test("a pack from before it opens as it was, with no key for it", () => {
    const pack = {
      ...texts(),
      ctaKeyword: "GIT",
      zipAssetId: uuid(1),
      coverAssetId: uuid(2),
    };
    expect(PublishPackOutput.parse(pack)).toEqual(pack);
    expect(packTexts(PublishPackOutput.parse(pack)).map((f) => f.path)).toEqual(
      expect.not.arrayContaining(["facebook/text.txt"]),
    );
  });

  test("what the owner saves takes the place of that platform's text only", () => {
    expect(savedPosts(both, { facebook, instagram: null })).toEqual({
      ...both,
      facebook,
    });
    const saves = (posts: object) =>
      PackTextsAction.safeParse({ action: "save", posts }).success;
    expect(saves({ facebook })).toBe(true);
    expect(saves({ facebook: null })).toBe(false);
    expect(saves({})).toBe(false);
    expect(saves({ facebook: { text: " " } })).toBe(false);
  });
});
