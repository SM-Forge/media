import { readFileSync } from "node:fs";
import {
  composeStoryboard,
  narration,
  ScriptOutput,
  StoryboardOutput,
  VoiceOutput,
} from "@media/schema";
import { describe, expect, test } from "vitest";
import { resolveScene } from "../src/index.js";

// ADR-M10 with the real library: the V1-16 plan fixture, composed with the
// word timings whisper.cpp gave for the same script in V1-17.
const worker = (path: string): unknown =>
  JSON.parse(
    readFileSync(
      new URL(`../../../apps/worker/test/fixtures/${path}`, import.meta.url),
      "utf8",
    ),
  );
const script = ScriptOutput.parse(worker("script/en-script.json"));
const { plan } = StoryboardOutput.parse(worker("storyboard/plan.json"));
const heard = (
  worker("voice/whisper-en.json") as {
    transcription: { text: string; offsets: { from: number; to: number } }[];
  }
).transcription.filter((s) => /\w/.test(s.text));
const tokens = narration(script).split(" ");
const voice = VoiceOutput.parse({
  audioAssetId: "6f1c1b7e-0000-4000-8000-0000000000a1",
  durationMs: 42_106,
  integratedLufs: -14.3,
  longestGapMs: 357,
  words: heard.map((s, i) => ({
    text: tokens[i],
    startMs: s.offsets.from,
    endMs: s.offsets.to,
    highlight: false,
  })),
});

describe("composing the plan with the voice (ADR-M10)", () => {
  test("the real plan and take make a valid Storyboard for the library", () => {
    expect(heard).toHaveLength(tokens.length);
    const { storyboard, issues } = composeStoryboard(
      plan,
      script,
      voice,
      resolveScene,
    );
    expect(issues).toEqual([]);
    expect(storyboard.scenes).toHaveLength(plan.scenes.length);
    expect(storyboard.scenes.at(-1)!.endMs).toBe(42_106);
    for (const s of storyboard.scenes) {
      const def = resolveScene(s.scene)!;
      expect(s.endMs - s.startMs).toBeGreaterThanOrEqual(def.minMs);
      expect(s.endMs - s.startMs).toBeLessThanOrEqual(def.maxMs);
    }
    // The CTA scene starts near the CTA's first word.
    const cta = storyboard.scenes.find((s) => s.scene.startsWith("cta-end"))!;
    const ctaWord = voice.words.findIndex((w) => w.text === "Comment");
    expect(Math.abs(cta.startMs - voice.words[ctaWord]!.startMs)).toBeLessThan(
      1500,
    );
  });
});
