import { describe, expect, test } from "vitest";
import {
  TrendScanInput,
  TrendScanOutput,
  titleKey,
  topicKeys,
  urlKey,
  type TrendTopic,
} from "../src/index.js";

// V11-01a (PRD FR-TP-2): the keys that find duplicates, and the scan contract.

describe("urlKey: two links to the same page get the same key", () => {
  test.each([
    ["https://www.example.org/post/", "url:example.org/post"],
    ["http://example.org/post#comments", "url:example.org/post"],
    [
      "https://example.org/post?utm_source=hn&utm_medium=x&ref=feed&fbclid=1",
      "url:example.org/post",
    ],
    ["https://EXAMPLE.org/Post", "url:example.org/Post"],
    [
      "https://www.youtube.com/watch?v=abc&utm_campaign=x&t=1",
      "url:youtube.com/watch?t=1&v=abc",
    ],
    ["https://example.org/", "url:example.org"],
  ])("%s → %s", (raw, key) => {
    expect(urlKey(raw)).toBe(key);
  });

  test("a different page keeps a different key", () => {
    expect(urlKey("https://example.org/a")).not.toBe(
      urlKey("https://example.org/b"),
    );
    expect(urlKey("https://example.org/a?id=1")).not.toBe(
      urlKey("https://example.org/a?id=2"),
    );
  });

  test("not an http(s) URL: no key", () => {
    expect(urlKey("not a url")).toBeUndefined();
    expect(urlKey("ftp://example.org/file")).toBeUndefined();
  });
});

describe("titleKey", () => {
  test("case, accents and punctuation do not matter", () => {
    expect(titleKey("Les alias Git : gagnez du temps !")).toBe(
      titleKey("les ALIAS git, gagnez du temps"),
    );
    expect(titleKey("Élan, déjà vu")).toBe("title:elan deja vu");
  });

  test("fewer than 3 words: no key", () => {
    expect(titleKey("Show HN")).toBeUndefined();
    expect(titleKey("  ...  ")).toBeUndefined();
  });

  test("topicKeys has the URL key and the title key", () => {
    expect(
      topicKeys({
        title: "Git worktree explained",
        url: "https://example.org/x/",
      }),
    ).toEqual(["url:example.org/x", "title:git worktree explained"]);
    expect(topicKeys({ title: "Short one" })).toEqual([]);
    expect(topicKeys({ title: "Short one", url: "bad" })).toEqual([]);
  });
});

const topic = (score: number): TrendTopic => ({
  source: { type: "hacker_news" },
  title: "A topic",
  url: "https://example.org/a",
  signal: "10 points",
  publishedAt: null,
  score,
  why: "fits",
  angle: "an idea",
  keys: ["url:example.org/a"],
});

describe("trend scan contract", () => {
  test("topics are sorted best first and at most 10", () => {
    const ok = {
      topics: [topic(90), topic(90), topic(40)],
      candidates: 3,
      sources: [],
    };
    expect(TrendScanOutput.safeParse(ok).success).toBe(true);
    const unsorted = { ...ok, topics: [topic(40), topic(90)] };
    expect(TrendScanOutput.safeParse(unsorted).success).toBe(false);
    const tooMany = {
      ...ok,
      topics: Array.from({ length: 11 }, () => topic(50)),
    };
    expect(TrendScanOutput.safeParse(tooMany).success).toBe(false);
  });

  test("a scan needs at least one source and a calendar date", () => {
    const input = {
      channel: { name: "Shell Shortcuts", language: "en", brief: "" },
      sources: [{ type: "hacker_news" }],
      exclude: [],
      pastTitles: [],
      agentOrder: ["claude-cli"],
      date: "2026-12-23",
    };
    expect(TrendScanInput.safeParse(input).success).toBe(true);
    expect(TrendScanInput.safeParse({ ...input, sources: [] }).success).toBe(
      false,
    );
    expect(
      TrendScanInput.safeParse({ ...input, date: "2026-12-23T06:00:00Z" })
        .success,
    ).toBe(false);
  });
});
