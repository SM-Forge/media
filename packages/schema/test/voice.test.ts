import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  DEFAULT_PACE,
  narration,
  narrationBeats,
  Pace,
  paceFromStyle,
  ScriptOutput,
  VOICE_TARGETS,
  VoiceInput,
  VoiceOutput,
} from "../src/index.js";

// V1-17: the voice take's targets (PRD FR-VO-2) and word timings (FR-VO-5).
const script = ScriptOutput.parse(
  JSON.parse(
    readFileSync(
      new URL(
        "../../../apps/worker/test/fixtures/script/en-script.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ),
);
const take = {
  audioAssetId: "6f1c1b7e-0000-4000-8000-0000000000a1",
  durationMs: 2000,
  integratedLufs: -14.3,
  longestGapMs: 357,
  words: [
    { text: "Three", startMs: 10, endMs: 340, highlight: false },
    { text: "aliases,", startMs: 340, endMs: 940, highlight: false },
  ],
};
const messages = (v: unknown) =>
  VoiceOutput.safeParse(v).error?.issues.map((i) => i.message) ?? [];

describe("voice", () => {
  test("the narration is the script's sections in order", () => {
    const text = narration(script);
    expect(text.startsWith(`${script.sections[0]!.text} `)).toBe(true);
    expect(text.endsWith(script.sections.at(-1)!.text)).toBe(true);
    expect(text.split(" ")).toHaveLength(140);
  });
  test("the input: language, narration, the channel's voice", () => {
    const input = {
      language: "fr",
      text: "Bonjour.",
      voice: { source: "library", engine: "kokoro", voice: "ff_siwis" },
      comment: null,
    };
    expect(VoiceInput.safeParse(input).success).toBe(true);
    expect(VoiceInput.safeParse({ ...input, text: "" }).success).toBe(false);
  });
  test("a take within −14 LUFS ±1, gaps ≤ 400 ms, words in order inside it", () => {
    expect(VOICE_TARGETS).toEqual({
      integratedLufs: -14,
      lufsTolerance: 1,
      maxGapMs: 400,
    });
    expect(messages(take)).toEqual([]);
    expect(messages({ ...take, integratedLufs: -13 })).toEqual([]);
    expect(
      messages({ ...take, integratedLufs: -15, longestGapMs: 400 }),
    ).toEqual([]);
    expect(messages({ ...take, integratedLufs: -12.9 })).toEqual([
      "the take is at -12.9 LUFS; the target is -14 ±1",
    ]);
    expect(messages({ ...take, longestGapMs: 401 })).toEqual([
      "a gap of 401 ms is left; gaps must be ≤ 400 ms",
    ]);
  });
  test("word timings: ordered, not reversed, inside the take, at least one", () => {
    const [a, b] = take.words as [
      (typeof take.words)[0],
      (typeof take.words)[0],
    ];
    expect(messages({ ...take, words: [b, a] })).toEqual([
      'the word "Three" (10–340 ms) is out of order or outside the take',
    ]);
    expect(
      messages({ ...take, words: [{ ...a, startMs: 400, endMs: 300 }] }),
    ).toEqual([
      'the word "Three" (400–300 ms) is out of order or outside the take',
    ]);
    expect(messages({ ...take, durationMs: 900 })).toEqual([
      'the word "aliases," (340–940 ms) is out of order or outside the take',
    ]);
    expect(VoiceOutput.safeParse({ ...take, words: [] }).success).toBe(false);
  });
});

describe("pace and beats (V1-29a)", () => {
  test("the pace rule of a STYLE.md, in its usual wordings", () => {
    expect(
      paceFromStyle(
        "8. **Voice:** Speak at 195–230 words per minute in one continuous delivery.",
      ),
    ).toEqual({ minWpm: 195, maxWpm: 230 });
    expect(paceFromStyle("Keep 170 to 200 wpm.")).toEqual({
      minWpm: 170,
      maxWpm: 200,
    });
    expect(paceFromStyle("Parler à 180-210 mots par minute.")).toEqual({
      minWpm: 180,
      maxWpm: 210,
    });
  });
  test("no rule, or a rule out of bounds, gives no pace", () => {
    expect(paceFromStyle("Speak clearly.")).toBeUndefined();
    expect(paceFromStyle("230–195 words per minute")).toBeUndefined();
    expect(paceFromStyle("400–500 words per minute")).toBeUndefined();
    expect(Pace.safeParse(DEFAULT_PACE).success).toBe(true);
  });
  test("a beat before each section after the first, by word index", () => {
    const beats = narrationBeats(script);
    expect(beats).toHaveLength(script.sections.length - 1);
    const words = narration(script).split(/\s+/);
    // Each beat is the first word of its section.
    beats.forEach((b, i) =>
      expect(words[b]).toBe(
        script.sections[i + 1]!.text.trim().split(/\s+/)[0],
      ),
    );
    // An empty section adds no second beat at the same word.
    const withEmpty = {
      ...script,
      sections: [
        script.sections[0]!,
        { ...script.sections[1]!, text: " " },
        ...script.sections.slice(1),
      ],
    };
    expect(narrationBeats(withEmpty)).toEqual(beats);
  });
  test("the voice input refuses a pace whose minimum is above its maximum", () => {
    expect(
      VoiceInput.safeParse({
        language: "en",
        text: "Hi there.",
        voice: { source: "library", engine: "kokoro", voice: "af_heart" },
        comment: null,
        pace: { minWpm: 230, maxWpm: 195 },
      }).success,
    ).toBe(false);
  });
});
