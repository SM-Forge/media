import { describe, expect, test } from "vitest";
import {
  Storyboard,
  StoryboardShape,
  storyboardIssues,
  storyboardSchema,
  STORYBOARD_SCHEMA_VERSION,
} from "../src/index.js";
import { resolve, storyboard } from "./fixtures.js";

// TS-2: every TRD §4.3 invariant has a contract test.
const full = storyboardSchema(resolve);
const messages = (sb: unknown, schema = full) => {
  const r = schema.safeParse(sb);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

test("a valid storyboard passes the full schema", () => {
  expect(full.safeParse(storyboard()).success).toBe(true);
  expect(STORYBOARD_SCHEMA_VERSION).toBe(1);
});

describe("structure", () => {
  test.each([
    ["schemaVersion", (sb: Record<string, unknown>) => (sb.schemaVersion = 2)],
    ["width", (sb: Record<string, unknown>) => (sb.width = 1920)],
    ["fps", (sb: Record<string, unknown>) => (sb.fps = 60)],
    ["language", (sb: Record<string, unknown>) => (sb.language = "de")],
    ["scenes empty", (sb: Record<string, unknown>) => (sb.scenes = [])],
    ["unknown key", (sb: Record<string, unknown>) => (sb.extra = true)],
    [
      "scene ref format",
      (sb: { scenes: { scene: string }[] }) =>
        (sb.scenes[0]!.scene = "title-card"),
    ],
    [
      "positive music gain",
      (sb: Record<string, unknown>) => (sb.music = { item: "calm", gainDb: 3 }),
    ],
  ])("rejects a bad %s", (_name, mutate) => {
    const sb = storyboard();
    mutate(sb as never);
    expect(StoryboardShape.safeParse(sb).success).toBe(false);
  });
});

describe("scenes are contiguous, start at 0 and end at audio.durationMs", () => {
  test("a gap", () => {
    const sb = storyboard();
    sb.scenes[1]!.startMs = 3100;
    expect(messages(sb).join()).toMatch(/starts at 3100 ms, expected 3000 ms/);
  });
  test("an overlap", () => {
    const sb = storyboard();
    sb.scenes[1]!.startMs = 2900;
    expect(messages(sb).join()).toMatch(/expected 3000 ms/);
  });
  test("not starting at 0", () => {
    const sb = storyboard();
    sb.scenes[0]!.startMs = 100;
    expect(messages(sb).join()).toMatch(/starts at 100 ms, expected 0 ms/);
  });
  test("ending before the audio", () => {
    const sb = storyboard();
    sb.audio.durationMs = 7000;
    expect(messages(sb).join()).toMatch(
      /scenes end at 6000 ms, expected audio.durationMs 7000 ms/,
    );
  });
  test("a scene ending before it starts", () => {
    const sb = storyboard();
    sb.scenes[0]!.endMs = 0 + 1;
    sb.scenes[0]!.startMs = 5;
    expect(messages(sb, Storyboard).join()).toMatch(/ends before it starts/);
  });
});

describe("each scene's duration is within its bounds", () => {
  test("too short", () => {
    const sb = storyboard();
    sb.scenes[0]!.endMs = 1000;
    sb.scenes[1]!.startMs = 1000;
    expect(messages(sb).join()).toMatch(/lasts 1000 ms, allowed 1500–4000 ms/);
  });
  test("too long", () => {
    const sb = storyboard();
    sb.audio.durationMs = 9000;
    sb.scenes[1]!.endMs = 9000;
    expect(messages(sb).join()).toMatch(/lasts 6000 ms, allowed 2500–5000 ms/);
  });
});

describe("props validate against the scene's propsSchema", () => {
  test("invalid props", () => {
    const sb = storyboard();
    sb.scenes[0]!.props = { title: "" };
    expect(messages(sb).join()).toMatch(
      /s1 \(title-card@1\) props are invalid: title/,
    );
  });
  test("a scene missing from the library", () => {
    const sb = storyboard();
    sb.scenes[0]!.scene = "nope@1";
    expect(messages(sb).join()).toMatch(/nope@1, which is not in the library/);
  });
  test("without a resolver, scenes are not looked up", () => {
    const sb = storyboard();
    sb.scenes[0]!.scene = "nope@1";
    expect(Storyboard.safeParse(sb).success).toBe(true);
  });
});

describe("caption words are monotonic and lie within the audio", () => {
  test("a word starting before the previous one ends", () => {
    const sb = storyboard();
    sb.captions.words[1]!.startMs = 200;
    expect(messages(sb).join()).toMatch(
      /caption word 1 \("stores"\) is not monotonic/,
    );
  });
  test("a word ending before it starts", () => {
    const sb = storyboard();
    sb.captions.words[2]!.endMs = 600;
    expect(messages(sb).join()).toMatch(
      /caption word 2 \("snapshots"\) is not monotonic/,
    );
  });
  test("a word after the audio", () => {
    const sb = storyboard();
    sb.captions.words[2]!.endMs = 6500;
    expect(messages(sb).join()).toMatch(/ends after the audio/);
  });
});

test("storyboardIssues reports paths for the gate UI", () => {
  const sb = storyboard();
  sb.scenes[1]!.startMs = 3100;
  expect(storyboardIssues(sb, resolve)[0]?.path).toEqual([
    "scenes",
    1,
    "startMs",
  ]);
});
