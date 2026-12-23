import { topicKeys, type TrendTopic } from "@media/schema";
import { describe, expect, test } from "vitest";
import { freshTopics, videoKeys, videoTitle } from "../src/domain/index.js";

// V11-01b (PRD FR-TP-2): what counts as a past video, and which topics of a
// finished scan are still new. Pure, 100 % branches (TS-1).

describe("videoKeys: a past video, as trend scans see it", () => {
  test("a URL topic: the title and the page", () => {
    expect(
      videoKeys({
        title: "Git worktree explained",
        topic: { type: "url", url: "https://www.example.org/worktree/" },
      }),
    ).toEqual(["url:example.org/worktree", "title:git worktree explained"]);
  });

  test("a text topic: the title and the text", () => {
    expect(
      videoKeys({
        title: "Git aliases",
        topic: { type: "text", text: "git aliases that save typing" },
      }),
    ).toEqual(["title:git aliases that save typing"]);
  });

  test("a text equal to the title gives one key; an app topic only its title", () => {
    expect(
      videoKeys({
        title: "Docker compose profiles",
        topic: { type: "text", text: "docker compose profiles" },
      }),
    ).toEqual(["title:docker compose profiles"]);
    expect(
      videoKeys({
        title: "Tasklet app promo",
        topic: { type: "app", repo: "https://github.com/example/tasklet" },
      }),
    ).toEqual(["title:tasklet app promo"]);
    expect(
      videoKeys({ title: "Short", topic: { type: "text", text: "Tiny" } }),
    ).toEqual([]);
  });
});

const topic = (title: string, url: string, score: number): TrendTopic => ({
  source: { type: "hacker_news" },
  title,
  url,
  signal: "1 point",
  publishedAt: null,
  score,
  why: "why",
  angle: "angle",
  keys: topicKeys({ title, url }),
});

describe("freshTopics", () => {
  test("drops what was seen meanwhile and repeats inside the list; ranks from 1", () => {
    const a = topic("A new shell is out today", "https://example.org/a", 90);
    const b = topic("Seen since the scan started", "https://example.org/b", 80);
    const c = topic(
      "Another take on the same page",
      "https://example.org/a/",
      70,
    );
    const d = topic("A third topic about git", "https://example.org/d", 60);
    const seen = new Set(b.keys);
    expect(
      freshTopics([a, b, c, d], seen).map((t) => [t.title, t.rank]),
    ).toEqual([
      ["A new shell is out today", 1],
      ["A third topic about git", 2],
    ]);
    expect(seen.size).toBe(b.keys.length);
  });
});

describe("videoTitle", () => {
  test("spaces collapsed; at most 120 characters", () => {
    expect(videoTitle("  Git   worktree \n explained ")).toBe(
      "Git worktree explained",
    );
    const long = videoTitle(`${"x".repeat(150)}`);
    expect(long).toHaveLength(120);
    expect(long.endsWith("…")).toBe(true);
  });
});
