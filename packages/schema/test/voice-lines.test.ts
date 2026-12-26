import { describe, expect, test } from "vitest";
import {
  asLibraryConfig,
  DEFAULT_PACE,
  guessedTake,
  libraryVoice,
  scriptLines,
  sentences,
  settingsIssues,
  speakingOf,
  speechKey,
  speechLines,
  tidyVoice,
  voiceIssues,
  VoiceInput,
  type ScriptOutput,
} from "../src/index.js";

const AIDEN = asLibraryConfig("aiden");

describe("the lines of a directed voice (FR-VO-10)", () => {
  test("sentences: not after a colon, a number's dot or an abbreviation", () => {
    expect(
      sentences(
        "One way out: move the code. It costs 22.5 dollars! Ask Dr. Smith… “Really?” Yes.",
      ),
    ).toEqual([
      "One way out: move the code.",
      "It costs 22.5 dollars!",
      "Ask Dr. Smith…",
      "“Really?”",
      "Yes.",
    ]);
    expect(sentences("Use e.g. a cat. it stays")).toEqual([
      "Use e.g. a cat. it stays",
    ]);
    expect(sentences("  ")).toEqual([]);
  });

  test("short sentences join a neighbour, and go from mood to mood", () => {
    expect(
      speechLines("The cause? One dead chip. And nobody can go there. Why?", {
        moods: ["curious", "dry", "calm", "calm"],
      }),
    ).toEqual([
      {
        text: "The cause? One dead chip.",
        mood: "curious, then dry",
        pause: "quick",
      },
      { text: "And nobody can go there. Why?", mood: "calm", pause: "long" },
    ]);
    expect(speechLines("Hi.")).toEqual([
      { text: "Hi.", mood: null, pause: "long" },
    ]);
  });

  test("sentences of one mood are one breath, up to 16 words", () => {
    const text =
      "The whole computer has seventy kilobytes. No free spot was big enough. They did something that nobody had done.";
    expect(
      speechLines(text, { moods: ["dry", "dry", "dry"] }).map((l) => l.text),
    ).toEqual([
      "The whole computer has seventy kilobytes. No free spot was big enough.",
      "They did something that nobody had done.",
    ]);
  });

  test("the script's pauses: a long or held one is never inside a line", () => {
    const text = "They waited for it. And then... It answered.";
    expect(speechLines(text, { pauses: ["quick", "hold", "long"] })).toEqual([
      { text: "They waited for it. And then...", mood: null, pause: "hold" },
      { text: "It answered.", mood: null, pause: "long" },
    ]);
    expect(speechLines(text, { pauses: ["quick", "rest", "long"] })).toEqual([
      { text: "They waited for it. And then...", mood: null, pause: "rest" },
      { text: "It answered.", mood: null, pause: "long" },
    ]);
    // One pause short: they would fall in the wrong place.
    expect(speechLines(text, { pauses: ["hold", "hold"] })).toEqual([
      { text, mood: null, pause: "long" },
    ]);
  });

  test("moods that do not match the sentences are spread in order", () => {
    const four =
      "This is the very first sentence of all. This is the second one of them. This is the third one of them. This is the fourth one of them.";
    expect(
      speechLines(four, { moods: ["warm", "dry"] }).map((l) => l.mood),
    ).toEqual(["warm", "dry"]);
    expect(
      speechLines("This is only one sentence.", { moods: ["warm", "dry"] })[0]!
        .mood,
    ).toBe("warm");
  });

  test("a line never crosses a section, and the lines are the narration", () => {
    const sections: ScriptOutput["sections"] = [
      { kind: "hook", text: "Wait.", moods: ["low"] },
      { kind: "context", text: "It took five long months." },
    ];
    const lines = scriptLines({ sections } as ScriptOutput);
    expect(lines).toEqual([
      { text: "Wait.", mood: "low", pause: "long" },
      { text: "It took five long months.", mood: null, pause: "long" },
    ]);
    const input = {
      language: "en",
      text: "Wait. It took five long months.",
      voice: AIDEN,
      comment: null,
    };
    expect(VoiceInput.safeParse({ ...input, lines }).success).toBe(true);
    expect(
      VoiceInput.safeParse({ ...input, lines: lines.slice(1) }).error?.issues,
    ).toMatchObject([
      { path: ["lines"], message: "the lines are not the text" },
    ]);
  });
});

// The owner on Voyager's last question: "as if it's the continuity of the story".
describe("the ending turns to the viewer (V12-40)", () => {
  const script = (text: string, moods?: string[]) =>
    ({
      sections: [
        { kind: "reveal", text: "And it finally made sense.", moods: ["warm"] },
        { kind: "cta", text, moods, pauses: ["long", "normal"] },
      ],
    }) as ScriptOutput;

  test("it is one line of its own, said in one breath", () => {
    expect(
      scriptLines(
        script("So, what about you? What still works in your house?", [
          "warm",
          "curious",
        ]),
      ),
    ).toEqual([
      { text: "And it finally made sense.", mood: "warm", pause: "long" },
      {
        text: "So, what about you? What still works in your house?",
        mood: "warm, then curious",
        pause: "long",
        closing: true,
      },
    ]);
    expect(scriptLines(script("One last thought."))[1]).toMatchObject({
      mood: null,
      closing: true,
    });
  });

  test.each(["quick", "normal", "long", "hold", "rest"] as const)(
    "a guessed take has half a second before the ending after %s",
    (pause) => {
      const withPause = script("So, what about you?");
      withPause.sections[0]!.pauses = [pause];
      const { words } = guessedTake(withPause);
      const i = words.findIndex((w) => w.text === "So,");
      expect(words[i]!.startMs - words[i - 1]!.endMs).toBe(500);
    },
  );
});

describe("Aiden, a directed library voice (V12-21)", () => {
  test("speaks English with its own engine", () => {
    expect(AIDEN).toEqual({
      source: "library",
      engine: "qwen3",
      voice: "aiden",
    });
    expect(speakingOf(AIDEN, "en")).toBe("directed");
    expect(voiceIssues(AIDEN, "en")).toEqual([]);
    expect(voiceIssues(AIDEN, "fr")[0]!.message).toBe(
      "aiden speaks en, not fr",
    );
    expect(voiceIssues({ ...AIDEN, engine: "kokoro" }, "en")[0]!.message).toBe(
      "kokoro does not have this voice; aiden uses qwen3",
    );
    expect(
      voiceIssues({ ...asLibraryConfig("af_heart"), engine: "qwen3" }, "en")[0]!
        .message,
    ).toBe("qwen3 does not have this voice; af_heart uses kokoro");
    expect(libraryVoice("aiden")!.name).toBe("Aiden");
  });

  test("has the tone settings and another take, no expressiveness; never a base voice", () => {
    expect(
      settingsIssues({ ...AIDEN, settings: { seed: 2, speed: 1.1 } }, "en"),
    ).toEqual([]);
    expect(
      settingsIssues({ ...AIDEN, settings: { expressiveness: 60 } }, "en")[0]!
        .message,
    ).toBe("a directed voice has no expressiveness setting");
    expect(
      settingsIssues({ ...AIDEN, settings: { pauseMs: 300 } }, "en")[0]!
        .message,
    ).toBe("a directed voice has no pauseMs setting");
    expect(tidyVoice({ ...AIDEN, settings: { seed: 0 } }, "en")).toEqual(AIDEN);
    expect(
      settingsIssues(
        {
          source: "clone",
          engine: "chatterbox",
          sampleAssetIds: ["6f1c1b7e-0000-4000-8000-0000000000a1"],
          settings: { baseVoice: "aiden" },
        },
        "en",
      )[0]!.message,
    ).toBe("aiden is not an English Kokoro voice");
  });

  test("its speech is kept when only the speed, the tone or the pace change", () => {
    const key = (settings = {}, pace = DEFAULT_PACE) =>
      speechKey({
        language: "en",
        text: "Hello.",
        voice: { ...AIDEN, settings },
        pace,
      });
    expect(key({ speed: 1.2, clarity: 1, warmth: 2 })).toBe(key());
    expect(key({}, { minWpm: 100, maxWpm: 120 })).toBe(key());
    expect(key({ seed: 1 })).not.toBe(key());
  });
});
