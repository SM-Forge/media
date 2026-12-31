import { readFileSync } from "node:fs";
import type { StepKind } from "@media/schema";
import { describe, expect, test } from "vitest";
import { lineDiff, MAX_DIFF_LINES, outputWords } from "../src/domain/index.js";
import { thumbnailOutput } from "./helpers/thumbnail.js";

const ops = (before: string, after: string) =>
  lineDiff(before, after).map((l) => `${l.op[0]} ${l.text}`);

describe("lineDiff (FR-PL-7)", () => {
  test("identical texts are all kept", () => {
    expect(ops("a\nb", "a\nb")).toEqual(["s a", "s b"]);
  });

  test("a changed line is removed, then added", () => {
    expect(ops("a\nb\nc", "a\nB\nc")).toEqual(["s a", "r b", "a B", "s c"]);
  });

  test("insertions and deletions at both ends", () => {
    expect(ops("b\nc", "a\nb\nc\nd")).toEqual(["a a", "s b", "s c", "a d"]);
    expect(ops("a\nb\nc\nd", "b\nc")).toEqual(["r a", "s b", "s c", "r d"]);
  });

  test("empty texts", () => {
    expect(ops("", "")).toEqual([]);
    expect(ops("", "a\nb")).toEqual(["a a", "a b"]);
    expect(ops("a", "")).toEqual(["r a"]);
  });

  test("keeps the longest common part", () => {
    expect(ops("x\na\nb\nc", "a\nb\nc\nx")).toEqual([
      "r x",
      "s a",
      "s b",
      "s c",
      "a x",
    ]);
  });

  test("past the size limit: everything removed, then everything added", () => {
    const big = Array.from({ length: MAX_DIFF_LINES + 1 }, (_, i) => `${i}`);
    const diff = lineDiff(big.join("\n"), "0");
    expect(diff).toHaveLength(MAX_DIFF_LINES + 2);
    expect(diff[0]).toEqual({ op: "remove", text: "0" });
    expect(diff.at(-1)).toEqual({ op: "add", text: "0" });
  });
});

/** What the worker's tests make. */
const made = (name: string): object =>
  JSON.parse(
    readFileSync(
      new URL(`../../worker/test/fixtures/${name}.json`, import.meta.url),
      "utf8",
    ),
  );
const words = (kind: StepKind, output: unknown) =>
  outputWords(kind, output)?.split("\n");
const id = "3f1c2b9e-1d8a-4c56-9b1e-0a1b2c3d4e5f";

describe("outputWords (FR-PL-7): each step in words a person reads", () => {
  test("topic", () => {
    const topic = { type: "text", text: "git aliases" };
    expect(words("topic", { title: "Git aliases", topic })).toEqual([
      "Title: Git aliases",
    ]);
  });

  test("research: a line for each fact; what its sources say and who an app is for, if any", () => {
    const fact = { claim: "It has 30 users.", source: "repo:README.md" };
    const plain = { topic: "t", angle: "Be quick. Be kind.", facts: [fact] };
    expect(words("research", { ...plain, avoid: ["Easy"] })).toEqual([
      "Angle: Be quick.",
      "Angle: Be kind.",
      "Fact: It has 30 users. (repo:README.md)",
      "Do not say: Easy",
    ]);
    const all = {
      ...{ ...plain, avoid: [] },
      sources: {
        ...{ point: "30 users", verdict: "one_source" },
        sides: [{ says: "Thirty", source: "repo:README.md" }],
      },
      visuals: [
        {
          ...{ kind: "image", assetId: id, shows: "A cat", credit: null },
          ...{ source: "https://example.org/cat", licence: "CC0" },
          ...{ width: 900, height: 900 },
        },
      ],
      app: {
        ...{ features: ["Sorts"], benefits: ["Time"] },
        ...{ targetUser: "Cooks", keyScreens: ["Home"] },
      },
    };
    expect(words("research", all)!.slice(2)).toEqual([
      "The main point: 30 users",
      "A source says: Thirty",
      "Fact: It has 30 users. (repo:README.md)",
      "Picture: A cat",
      "Who the app is for: Cooks",
      "What it does: Sorts",
      "What people gain: Time",
      "Screen to show: Home",
    ]);
  });

  test("script: hooks, sentences, how they are said, sums", () => {
    const hook = (text: string) => ({ text, why: "w" });
    const plain = {
      ...{ hooks: [hook("Stop."), hook("Wait.")], chosenHook: 1 },
      ...{ rationale: "r", sections: [{ kind: "hook", text: "Wait." }] },
    };
    expect(words("script", plain)).toEqual([
      "Hook 1: Stop.",
      "Hook 2: Wait.",
      "Chosen: hook 2",
      "Hook: Wait.",
    ]);
    expect(
      words("script", {
        ...plain,
        sections: [
          { kind: "point", text: "One. Two!", moods: ["calm", "quick"] },
        ],
        sums: [{ number: "3", how: "1 + 2", assumes: null }],
      })!.slice(3),
    ).toEqual([
      "Point: One.",
      "Point: Two!",
      "Point, how it is said: calm · quick",
      "Worked out: 3, from 1 + 2",
    ]);
  });

  test("storyboard: a line for each scene, without its data", () => {
    const board = made("storyboard/plan") as {
      plan: { scenes: { props: unknown }[] };
      sceneRequests: unknown[];
    };
    board.plan.scenes[1]!.props = {};
    board.sceneRequests = [
      {
        description: "A wall of clocks",
        ...{ closestScene: "big-number@1", section: 0 },
      },
    ];
    const said = words("storyboard", board)!;
    expect(said.slice(0, 4)).toEqual([
      "Kinetic text: Three aliases, one minute · aliases",
      "Kinetic text lasts: 2.4 s",
      "Big number: no text on screen",
      "Big number lasts: 3.5 s",
    ]);
    expect(said.at(-1)).toBe("Scene asked for: A wall of clocks");
    expect(said).toHaveLength(25);
  });

  test("voice: its length, its speed when it is known, and what it says", () => {
    const word = (text: string, i: number) => ({
      ...{ text, highlight: false, startMs: i * 300, endMs: i * 300 + 200 },
    });
    const take = {
      ...{ audioAssetId: id, durationMs: 1_200, integratedLufs: -14 },
      ...{ longestGapMs: 100, words: ["Hi", "you.", "Bye."].map(word) },
    };
    const says = ["Says: Hi you.", "Says: Bye."];
    expect(words("voice", take)).toEqual(["Length: 1.2 s", ...says]);
    expect(words("voice", { ...take, wordsPerMinute: 150 })).toEqual([
      ...["Length: 1.2 s", "Speed: 150 words a minute", ...says],
    ]);
  });

  test("preview: what it was made with, and its sounds", () => {
    const plain = { storyboardStepVersion: 2, voiceStepVersion: 1 };
    const with2 = ["Made with: storyboard v2", "Made with: voice v1"];
    expect(words("preview", plain)).toEqual(with2);
    const sound = {
      ...{ id: "s", by: "moment", atMs: 4_100, hear: "a door", why: "" },
      ...{ gainDb: -6, chosen: 0 },
      choices: [
        {
          ...{ sound: "kenney-door", title: "Door 1", collection: "" },
          ...{ source: "kenney", licence: "CC0-1.0", credit: null },
          ...{ page: null, assetId: id, durationMs: 300, leadMs: 0 },
        },
      ],
    };
    expect(
      words("preview", {
        ...plain,
        sounds: [sound, { ...sound, chosen: null }],
      }),
    ).toEqual([
      ...with2,
      "Sound at 0:04.1: a door, “Door 1”",
      "Sound at 0:04.1: a door, silent",
    ]);
  });

  test("thumbnail: the choice and the words of each option, or that there is none", () => {
    const said = words(
      "thumbnail",
      thumbnailOutput([id, id, id], [id, id, id]),
    )!;
    expect(said).toHaveLength(7);
    expect(said[0]).toMatch(/^Chosen: option \d$/);
    expect(said[2]).toMatch(/^Option 1, its words: /);
    expect(words("thumbnail", { type: "title_card" })).toEqual([
      "No thumbnail: a plain title card",
    ]);
  });

  test("final: its length, its loudness, and what was found in it", () => {
    const film = {
      ...{ videoAssetId: id, durationMs: 60_000 },
      ...{ integratedLufs: -14, truePeakDb: -1.4 },
    };
    const plain = ["Length: 60.0 s", "Loudness: -14 LUFS"];
    expect(words("final", film)).toEqual(plain);
    expect(
      words("final", {
        ...film,
        broken: [{ what: "black", atMs: 0 }],
        checks: {
          ran: ["text"],
          findings: [{ check: "text", atMs: 5_000, what: "Too small" }],
        },
      }),
    ).toEqual([
      ...plain,
      "Broken at 0:00.0: The picture is black.",
      "To look at, 0:05.0: Too small",
    ]);
  });

  test("publish pack: the texts of each platform, line by line", () => {
    const pack = {
      ...{ coverTitle: "Aliases", zipAssetId: id, coverAssetId: id },
      posts: {
        instagram: { caption: "Try it.\n\nComment GATE" },
        ...{ tiktok: null, youtube_shorts: null },
      },
      ...{ hashtags: ["#a", "#b", "#c"], ctaKeyword: "GATE" },
    };
    const plain = [
      "Title on the cover: Aliases",
      "Instagram caption: Try it.",
      "Instagram caption: Comment GATE",
      "Hashtags: #a #b #c",
    ];
    expect(words("publish_pack", pack)).toEqual([...plain, "Keyword: GATE"]);
    expect(words("publish_pack", { ...pack, ctaKeyword: null })).toEqual(plain);
  });

  test("nothing made, or an older form: no words", () => {
    expect(outputWords("script", null)).toBeNull();
    expect(outputWords("script", { text: "from long ago" })).toBeNull();
  });
});
