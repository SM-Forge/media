// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  narration,
  type ScriptOutput,
  type Step,
  type VideoDetail,
} from "@media/schema";
import { describe, expect, test } from "vitest";
import { composeFor } from "../../src/web/preview.js";
import { sceneText } from "../../src/web/step-views.js";

// V1-19: what the preview gate composes (ADR-M10).
const fixture = (name: string) =>
  JSON.parse(
    // Not `new URL(…, import.meta.url)`: Vite rewrites it under jsdom.
    readFileSync(
      join(__dirname, `../../../worker/test/fixtures/${name}.json`),
      "utf8",
    ),
  );
const script = fixture("script/en-script") as ScriptOutput;
const plan = fixture("storyboard/plan");
const step = (kind: Step["kind"], version: number, over: Partial<Step>): Step =>
  ({
    id: `6f1c1b7e-0000-4000-8000-00000000${kind.length}${version}00`.slice(
      0,
      36,
    ),
    videoId: "6f1c1b7e-0000-4000-8000-000000000001",
    kind,
    version,
    status: "approved",
    input: {},
    output: null,
    comment: null,
    rationale: null,
    stale: false,
    failure: null,
    createdAt: "2026-12-24T10:00:00.000Z",
    ...over,
  }) as Step;
const words = (n: number) =>
  narration(script)
    .split(" ")
    .slice(0, n)
    .map((text, i) => ({
      text,
      startMs: i * 300,
      endMs: i * 300 + 280,
      highlight: false,
    }));
const video = (
  voiceWords: ReturnType<typeof words>,
  durationMs: number,
): VideoDetail =>
  ({
    id: "6f1c1b7e-0000-4000-8000-000000000001",
    channelId: plan.plan.channelId,
    title: "Git aliases",
    status: "in_progress",
    steps: [
      step("storyboard", 1, {
        input: {
          channelId: plan.plan.channelId,
          language: "en",
          script,
          styleMd: "",
          captionStyle: "pop",
          agentOrder: ["claude-cli"],
          comment: null,
        },
        output: plan,
      }),
      step("voice", 1, {
        output: {
          audioAssetId: "6f1c1b7e-0000-4000-8000-0000000000a1",
          durationMs,
          integratedLufs: -14,
          longestGapMs: 300,
          words: voiceWords,
        },
      }),
    ],
  }) as unknown as VideoDetail;
const preview = (storyboardStepVersion: number, over: object = {}) =>
  step("preview", 1, {
    status: "waiting_owner",
    output: { storyboardStepVersion, voiceStepVersion: 1, ...over },
  });

describe("the preview's composition", () => {
  test("a take that fits gives a playable Storyboard", () => {
    const composed = composeFor(video(words(140), 42_000), preview(1));
    expect("issues" in composed && composed.issues).toEqual([]);
  });
  test("a take too short for the planned scenes is reported, not played", () => {
    const composed = composeFor(
      video(words(140).slice(0, 20), 6_000),
      preview(1),
    );
    expect("issues" in composed && composed.issues.length).toBeGreaterThan(0);
  });
  test("its sounds are the chosen ones; without any, it says why (FR-SD-1)", () => {
    const take = video(words(140), 42_000);
    expect(composeFor(take, preview(1))).toMatchObject({ sounds: [] });
    expect(composeFor(take, preview(1, { noSounds: "failed" }))).toMatchObject({
      noSounds: expect.stringContaining("could not be made"),
    });
    const assetId = "6f1c1b7e-0000-4000-8000-0000000000e1";
    const sounds = [
      {
        id: "m1",
        by: "moment",
        atMs: 4_000,
        hear: "a door shuts",
        why: "",
        gainDb: -8,
        choices: [
          {
            sound: "sonniss-0123456789ab",
            title: "Door",
            collection: "",
            source: "Sonniss GDC",
            licence: "Sonniss-GDC",
            credit: null,
            page: null,
            assetId,
            durationMs: 900,
            leadMs: 50,
          },
        ],
        chosen: 0,
      },
    ];
    expect(composeFor(take, preview(1, { sounds }))).toMatchObject({
      sounds: [{ assetId, startMs: 3_950, durationMs: 900, gainDb: -8 }],
    });
  });
  test("a version the preview names but the video lacks", () => {
    expect(composeFor(video(words(140), 42_000), preview(2))).toEqual({
      problem:
        "The approved storyboard or voice this preview names is missing.",
    });
  });
});

test("a scene's text is what it shows, not its cues, pictures or drawing", () => {
  expect(
    sceneText({
      visual: "6f1c1b7e-0000-4000-8000-0000000000a1",
      title: { text: "The tank", on: "tank" },
      links: [{ text: "It leaked", icon: "drop", on: "leaked" }],
      style: "slam",
      colour: "#ff0000",
    }),
  ).toBe("The tank · It leaked");
  expect(
    sceneText({
      brief: "A clock",
      instead: { scene: "photo@1", props: { label: { text: "x" } } },
      drawing: { idea: "y" },
    }),
  ).toBe("A clock");
});
