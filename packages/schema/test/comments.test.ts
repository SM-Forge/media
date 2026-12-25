import { describe, expect, test } from "vitest";
import {
  commentContext,
  CommentCreate,
  CommentUpdate,
  isCommentable,
  readsComments,
  agentAnswer,
  revisionComment,
  STEP_KINDS,
  timecode,
  type Storyboard,
} from "../src/index.js";

// PRD FR-PL-9: comments at a time of the video, and what the agent reads.

const context = { scene: "terminal@1" as const, words: "three aliases" };
const word = (text: string, startMs: number) => ({
  text,
  startMs,
  endMs: startMs + 400,
  highlight: false,
});
const storyboard = {
  scenes: [
    { scene: "hook-title@1", startMs: 0, endMs: 3_000 },
    { scene: "terminal@1", startMs: 3_000, endMs: 9_000 },
  ],
  captions: {
    words: [
      word("Stop", 0),
      word("typing", 1_000),
      word("git", 2_600),
      word("status", 4_000),
      word("today", 8_000),
    ],
  },
} as unknown as Storyboard;

describe("timecoded comments (FR-PL-9)", () => {
  test("a comment has a text, a change changes something", () => {
    const comment = { atMs: 1_200, text: "  Too fast ", context };
    expect(CommentCreate.parse(comment).text).toBe("Too fast");
    for (const wrong of [
      { ...comment, text: "  " },
      { ...comment, text: "x".repeat(2_001) },
      { ...comment, atMs: -1 },
      { ...comment, context: { ...context, scene: "terminal" } },
    ])
      expect(CommentCreate.safeParse(wrong).success).toBe(false);
    expect(CommentUpdate.safeParse({ resolved: true }).success).toBe(true);
    expect(CommentUpdate.safeParse({ text: "Slower" }).success).toBe(true);
    expect(CommentUpdate.safeParse({}).success).toBe(false);
  });

  test("they are left where the video plays, and read by the agents that decide what is said, seen and heard", () => {
    expect(STEP_KINDS.filter(isCommentable)).toEqual(["preview", "final"]);
    expect(STEP_KINDS.filter(readsComments)).toEqual([
      "research",
      "script",
      "storyboard",
      "preview",
    ]);
  });

  test("a time knows its scene and the words around it", () => {
    expect(timecode(67_449)).toBe("1:07.4");
    expect(commentContext(storyboard, 3_000)).toEqual({
      scene: "terminal@1",
      words: "git status",
    });
    expect(commentContext(storyboard, 0)).toEqual({
      scene: "hook-title@1",
      words: "Stop typing",
    });
    expect(commentContext(undefined, 0)).toEqual({ scene: null, words: "" });
    const empty = { ...storyboard, scenes: [] };
    expect(commentContext(empty, 0).scene).toBeNull();
  });

  test("a revision without comments sends the owner's words alone", () => {
    expect(
      revisionComment({ comment: "Shorter.", open: [], previous: undefined }),
    ).toBe("Shorter.");
    // V12-24: the agent gets the version the comment is about.
    const sent = revisionComment({
      comment: "Shorter.",
      open: [],
      previous: { a: 1 },
    })!;
    expect(sent.startsWith("Shorter.\n\nYour previous version (JSON).")).toBe(
      true,
    );
    expect(sent).toContain("keep everything else word for word");
    expect(sent).toContain('"a": 1');
    expect(sent).not.toContain("The owner watched");
    expect(revisionComment({ comment: null, open: [] })).toBeNull();
  });

  test("a revision starts from what the agent wrote, not from the worker's files", () => {
    const brief = {
      topic: "The flood",
      angle: "Painted over",
      facts: [{ claim: "A tank burst.", source: "https://example.org/a" }],
      avoid: [],
    };
    const file = {
      assetId: "6f1c1b7e-0000-4000-8000-0000000000aa",
      source: "https://example.org/page",
      licence: "CC0",
      credit: null,
      width: 1200,
      height: 800,
    };
    const answer = agentAnswer("research", {
      ...brief,
      visuals: [
        { ...file, kind: "page", shows: "the report", quote: "it leaked" },
        { ...file, kind: "logo", shows: "Example" },
      ],
      leftOut: [{ kind: "image", shows: "the tank", why: "no licence" }],
    });
    expect(answer).toEqual({
      ...brief,
      visualIdeas: [
        {
          kind: "page",
          shows: "the report",
          url: "https://example.org/page",
          quote: "it leaked",
        },
        { kind: "logo", shows: "Example", url: null, quote: null },
      ],
    });

    const texts = {
      coverTitle: "The flood",
      posts: {
        instagram: { caption: "Would you have said something?" },
        tiktok: null,
        youtube_shorts: null,
      },
      hashtags: ["#boston", "#history", "#molasses"],
    };
    const pack = {
      ...texts,
      ctaKeyword: null,
      zipAssetId: file.assetId,
      coverAssetId: file.assetId,
    };
    expect(agentAnswer("publish_pack", pack)).toEqual(texts);

    expect(agentAnswer("script", { sections: [] })).toEqual({ sections: [] });
    // No agent, or a version that has no answer.
    expect(agentAnswer("voice", { words: [] })).toBeUndefined();
    for (const kind of STEP_KINDS)
      expect(agentAnswer(kind, null)).toBeUndefined();
  });

  test("a revision sends every open comment in order, with its time and context, and the version to change", () => {
    const sent = revisionComment({
      comment: "More energy.",
      open: [
        { atMs: 12_340, text: "Too small.\n\nMake it big.", context },
        {
          atMs: 900,
          text: "Late",
          context: { scene: null, words: "" },
        },
      ],
      previous: { plan: "old" },
    })!;
    expect(sent.startsWith("More energy.\n\nThe owner watched")).toBe(true);
    const lines = sent.split("\n").filter((l) => l.startsWith("- At"));
    expect(lines).toEqual([
      "- At 0:00.9: Late",
      '- At 0:12.3 (scene terminal@1; the voice says "three aliases"): Too small. Make it big.',
    ]);
    expect(sent).toContain('"plan": "old"');
    for (const previous of [undefined, null])
      expect(
        revisionComment({
          comment: null,
          open: [{ atMs: 0, text: "Late", context }],
          previous,
        }),
      ).not.toContain("previous version (JSON)");
  });
});
