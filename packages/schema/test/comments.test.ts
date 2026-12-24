import { describe, expect, test } from "vitest";
import {
  commentContext,
  CommentCreate,
  CommentUpdate,
  isCommentable,
  readsComments,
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

  test("they are left where the video plays, and read by the agents that decide what it says and shows", () => {
    expect(STEP_KINDS.filter(isCommentable)).toEqual(["preview", "final"]);
    expect(STEP_KINDS.filter(readsComments)).toEqual([
      "research",
      "script",
      "storyboard",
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
      revisionComment({ comment: "Shorter.", open: [], previous: { a: 1 } }),
    ).toBe("Shorter.");
    expect(revisionComment({ comment: null, open: [] })).toBeNull();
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
