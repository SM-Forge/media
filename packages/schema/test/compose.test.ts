import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  CAPTION_STYLES,
  captionStyle,
  composeStoryboard,
  fitDurations,
  SAFE_ZONES,
  safeZoneFor,
  sectionStarts,
  type CaptionWord,
  type ScriptOutput,
  type StoryboardPlan,
  type VoiceOutput,
} from "../src/index.js";

// ADR-M10: the Storyboard is composed at preview from the plan and the voice.
const word = (text: string, startMs: number, endMs: number): CaptionWord => ({
  text,
  startMs,
  endMs,
  highlight: false,
});
const script = {
  sections: [
    { kind: "hook", text: "Type less." },
    { kind: "value", text: "Aliases save keys." },
    { kind: "cta", text: "Comment GIT." },
  ],
} as unknown as ScriptOutput;
const words = [
  word("Type", 0, 300),
  word("less.", 300, 900),
  word("Aliases", 1000, 1500),
  word("save", 1500, 1800),
  word("keys.", 1800, 2600),
  word("Comment", 3000, 3400),
  word("GIT.", 3400, 4000),
];
const voice: VoiceOutput = {
  audioAssetId: "6f1c1b7e-0000-4000-8000-0000000000a1",
  durationMs: 4200,
  integratedLufs: -14,
  longestGapMs: 400,
  words,
};
const plan = (durations: [number, number][]): StoryboardPlan => ({
  schemaVersion: 1,
  channelId: "6f1c1b7e-0000-4000-8000-0000000000c1",
  language: "en",
  captions: { style: "pop" },
  scenes: durations.map(([section, durationMs], i) => ({
    id: `s${i + 1}`,
    scene: "kinetic-text@1",
    section,
    durationMs,
    props: {},
  })),
});
/** A stand-in library: every scene accepts any props, within `minMs`–6000 ms. */
const library =
  (minMs: number): Parameters<typeof composeStoryboard>[3] =>
  () => ({ minMs, maxMs: 6000, propsSchema: z.unknown() });
const spans = (
  p: StoryboardPlan,
  resolve?: Parameters<typeof composeStoryboard>[3],
) =>
  composeStoryboard(p, script, voice, resolve).storyboard.scenes.map((s) => [
    s.startMs,
    s.endMs,
  ]);

describe("composition", () => {
  test("each section runs from its first word to the next section's", () => {
    expect(sectionStarts(script, words)).toEqual([0, 1000, 3000]);
    expect(
      spans(
        plan([
          [0, 2000],
          [1, 2000],
          [2, 2000],
        ]),
      ),
    ).toEqual([
      [0, 1000],
      [1000, 3000],
      [3000, 4200],
    ]);
  });
  test("if the captions lost or gained words, sections are placed by proportion", () => {
    // 6 words heard for 7 script words: section 2 starts at word round(5 × 6/7) = 4.
    expect(sectionStarts(script, words.slice(1))).toEqual([0, 1500, 3000]);
  });
  test("scenes of a section share it as planned", () => {
    expect(
      spans(
        plan([
          [0, 1000],
          [1, 3000],
          [1, 1000],
          [2, 1000],
        ]),
      ),
    ).toEqual([
      [0, 1000],
      [1000, 2500],
      [2500, 3000],
      [3000, 4200],
    ]);
  });
  test("with the library, durations fit each scene's bounds and still end with the take", () => {
    expect(
      spans(
        plan([
          [0, 1000],
          [1, 3000],
          [1, 1000],
          [2, 1000],
        ]),
        library(900),
      ),
    ).toEqual([
      // s3 (500 ms) is pinned to 900; that squeezes s1 below 900, so it is
      // pinned too; s2 and s4 share the rest 1500:1200.
      [0, 900],
      [900, 2233],
      [2233, 3133],
      [3133, 4200],
    ]);
  });
  test("a take too short for the scenes' minimums is reported", () => {
    const { issues } = composeStoryboard(
      plan([
        [0, 1000],
        [1, 1000],
        [2, 1000],
      ]),
      script,
      voice,
      library(1500),
    );
    // Every scene is pinned to its minimum; the last one ends with the take.
    expect(issues.map((i) => i.message)).toEqual([
      "scene s3 (kinetic-text@1) lasts 1200 ms, allowed 1500–6000 ms",
    ]);
  });
  test("fitDurations: pins scenes outside their bounds, shares the rest", () => {
    const b = { minMs: 1000, maxMs: 2000 };
    expect(fitDurations([500, 1500, 1500], [b, b, b], 4500)).toEqual([
      1000, 1750, 1750,
    ]);
    expect(fitDurations([3000, 1000], [b, undefined], 4000)).toEqual([
      2000, 2000,
    ]);
    expect(fitDurations([0, 0], [undefined, undefined], 1000)).toEqual([
      500, 500,
    ]);
  });
  test("the music and the caption style carry over; captions are the voice's words", () => {
    const p = { ...plan([[0, 1000]]), music: { item: "lofi@1", gainDb: -18 } };
    const { storyboard } = composeStoryboard(p, script, voice);
    expect(storyboard.music).toEqual({ item: "lofi@1", gainDb: -18 });
    // With each section's start, for the headline labels (V11-02g).
    expect(storyboard.captions).toEqual({
      style: "pop",
      words,
      sections: script.sections.map((sec, k) => ({
        kind: sec.kind,
        startMs: sectionStarts(script, words)[k],
      })),
    });
    expect(storyboard.audio).toEqual({
      assetId: voice.audioAssetId,
      durationMs: 4200,
    });
    expect(
      "music" in composeStoryboard(plan([[0, 1000]]), script, voice).storyboard,
    ).toBe(false);
  });
  test("the take's mouth cues go to the storyboard, only when it has them (V11-02b)", () => {
    const mouthCues = [
      { startMs: 0, endMs: 300, shape: "B" },
      { startMs: 300, endMs: 4200, shape: "X" },
    ] as const;
    const p = plan([[0, 1000]]);
    expect(
      composeStoryboard(p, script, { ...voice, mouthCues: [...mouthCues] })
        .storyboard.mouthCues,
    ).toEqual(mouthCues);
    expect("mouthCues" in composeStoryboard(p, script, voice).storyboard).toBe(
      false,
    );
  });
});

describe("captions and safe zones (FR-RD-3, TRD §8)", () => {
  test("the presenter's poses become beats at each scene's start, only when the plan has them (V11-02f)", () => {
    const p = plan([
      [0, 1000],
      [1, 1000],
      [2, 1000],
    ]);
    expect(
      "presenterBeats" in composeStoryboard(p, script, voice).storyboard,
    ).toBe(false);
    p.scenes[0]!.presenter = { pose: "wave", expression: "smile" };
    p.scenes[2]!.presenter = { pose: "thumbs-up", expression: "excited" };
    const { storyboard } = composeStoryboard(p, script, voice);
    expect(storyboard.presenterBeats).toEqual([
      {
        startMs: storyboard.scenes[0]!.startMs,
        pose: "wave",
        expression: "smile",
      },
      {
        startMs: storyboard.scenes[2]!.startMs,
        pose: "thumbs-up",
        expression: "excited",
      },
    ]);
  });

  test("caption styles; an unknown one falls back to pop", () => {
    expect(captionStyle("calm")).toBe(CAPTION_STYLES.calm);
    expect(captionStyle("neon")).toBe(CAPTION_STYLES.pop);
    expect(captionStyle("toString")).toBe(CAPTION_STYLES.pop);
  });
  test("the safe zone is the intersection of the channel's platforms", () => {
    const zone = safeZoneFor(["tiktok", "instagram"]);
    expect(zone).toEqual({ top: 260, bottom: 420, left: 120, right: 195 });
    expect(safeZoneFor(["tiktok", "youtube_shorts"])).toEqual({
      top: 260,
      bottom: 420,
      left: 90,
      right: 160,
    });
    expect(safeZoneFor([])).toEqual(zone);
    for (const z of Object.values(SAFE_ZONES))
      expect(z.top + z.bottom).toBeLessThan(1920 / 2);
  });
});
