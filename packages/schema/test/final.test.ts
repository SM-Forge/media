import { describe, expect, test } from "vitest";
import { FINAL_SPEC, FinalOutput } from "../src/index.js";

// V1-20: the final MP4's measurements against TRD §8.
const video = {
  videoAssetId: "6f1c1b7e-0000-4000-8000-0000000000f1",
  durationMs: 42_176,
  integratedLufs: -14,
  truePeakDb: -1.4,
};
const messages = (v: unknown) =>
  FinalOutput.safeParse(v).error?.issues.map((i) => i.message) ?? [];

describe("final output (TRD §8)", () => {
  test("the spec", () => {
    expect(FINAL_SPEC).toMatchObject({
      width: 1080,
      height: 1920,
      fps: "30/1",
      pixelFormat: "yuv420p",
      colorSpace: "bt709",
      sampleRate: 48_000,
      channels: 2,
      integratedLufs: -14,
      maxTruePeakDb: -1,
    });
  });
  test("within −14 LUFS ±1, true peak ≤ −1 dBTP, 30–90 s", () => {
    expect(messages(video)).toEqual([]);
    expect(
      messages({
        ...video,
        integratedLufs: -15,
        truePeakDb: -1,
        durationMs: 30_000,
      }),
    ).toEqual([]);
    expect(
      messages({
        ...video,
        integratedLufs: -12.8,
        truePeakDb: -0.5,
        durationMs: 29_900,
      }),
    ).toEqual([
      "the video is at -12.8 LUFS; the target is -14 ±1",
      "the true peak is -0.5 dBTP; at most -1",
      "the video lasts 29.9 s; TRD §8 allows 30–90 s",
    ]);
  });
  test("what was found in it never refuses it (V12-46)", () => {
    const checks = {
      ran: ["words", "picture"],
      findings: [{ check: "words", atMs: 900, what: "“git” cannot be heard." }],
    };
    expect(FinalOutput.parse({ ...video, checks }).checks).toEqual(checks);
  });
});
