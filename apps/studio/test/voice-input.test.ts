import {
  asLibraryConfig,
  VoiceInput,
  type ScriptOutput,
  type VoiceConfig,
} from "@media/schema";
import { expect, test } from "vitest";
import { voiceInput, type InputContext } from "../src/pipeline/inputs.js";

const script: ScriptOutput = {
  hooks: [
    { text: "It answered.", why: "a" },
    { text: "They waited.", why: "b" },
  ],
  chosenHook: 0,
  rationale: "r",
  sections: [
    {
      kind: "hook",
      text: "It answered.",
      moods: ["relieved"],
      pauses: ["hold"],
    },
    { kind: "cta", text: "What would you say to it?", moods: ["warm"] },
  ],
};
const inputFor = (voice: VoiceConfig, own: VoiceConfig | null = null) =>
  VoiceInput.parse(
    voiceInput({
      video: { voice: own },
      channel: { language: "en", voice, styleMd: "", avatar: null },
      approved: { script: { version: 1, output: script } },
    } as unknown as InputContext),
  );

test("a directed voice gets each line with its mood (FR-VO-10); another voice gets the text", () => {
  expect(inputFor(asLibraryConfig("aiden"))).toMatchObject({
    text: "It answered. What would you say to it?",
    lines: [
      { text: "It answered.", mood: "relieved", pause: "hold" },
      { text: "What would you say to it?", mood: "warm", pause: "long" },
    ],
  });
  expect(inputFor(asLibraryConfig("af_heart"))).not.toHaveProperty("lines");
});

test("a video's own voice speaks instead of the channel's (FR-VO-11)", () => {
  const input = inputFor(asLibraryConfig("af_heart"), asLibraryConfig("aiden"));
  expect(input.voice).toEqual(asLibraryConfig("aiden"));
  expect(input.lines).toHaveLength(2);
});
