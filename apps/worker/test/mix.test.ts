import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec, ProcessRequest } from "@media/agents";
import type { CaptionWord, HeardSound } from "@media/schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { mixed, mixTrack } from "../src/index.js";

// V12-31 (FR-SD-3): the film's sound is the voice and the preview's effects.
const RATE = 48_000;
const word = (startMs: number, endMs: number): CaptionWord => ({
  text: "x",
  startMs,
  endMs,
  highlight: false,
});
/** `seconds` of stereo at one level. */
const flat = (seconds: number, level: number) =>
  new Float32Array(Math.round(seconds * RATE) * 2).fill(level);
const sound = (over: Partial<HeardSound> = {}): HeardSound => ({
  assetId: "6f1c1b7e-0000-4000-8000-0000000000e1",
  startMs: 1_000,
  durationMs: 500,
  gainDb: 0,
  ...over,
});
/** The left channel at `ms`. */
const at = (track: Float32Array, ms: number) =>
  track[Math.round((ms * RATE) / 1000) * 2];

describe("the mix", () => {
  test("a sound plays at its moment, at its level, over a voice kept whole", () => {
    const track = mixed(
      flat(3, 0.2),
      [{ sound: sound({ gainDb: -20 }), samples: flat(0.5, 0.5) }],
      [],
    );
    expect(track).toHaveLength(3 * RATE * 2);
    // Everything is halved, for headroom; the end brings it back.
    expect(at(track, 990)).toBeCloseTo(0.1);
    expect(at(track, 1_200)).toBeCloseTo(0.1 + 0.025);
    expect(at(track, 1_510)).toBeCloseTo(0.1);
  });

  test("it is lower while the voice speaks", () => {
    const track = mixed(
      flat(3, 0),
      [{ sound: sound({ startMs: 0 }), samples: flat(3, 0.5) }],
      [word(1_000, 2_000)],
    );
    expect(at(track, 500)).toBeCloseTo(0.25);
    expect(at(track, 1_500)).toBeCloseTo(0.25 * 0.58);
    expect(at(track, 2_500)).toBeCloseTo(0.25);
  });

  test("one that starts before the film, or ends after it, is cut there", () => {
    const track = mixed(
      flat(1, 0),
      [
        { sound: sound({ startMs: -200 }), samples: flat(0.5, 0.5) },
        { sound: sound({ startMs: 900 }), samples: flat(0.5, 0.5) },
      ],
      [],
    );
    expect(track).toHaveLength(RATE * 2);
    expect(at(track, 100)).toBeCloseTo(0.25);
    expect(at(track, 350)).toBe(0);
    expect(at(track, 950)).toBeCloseTo(0.25);
  });
});

describe("its loudness", () => {
  let cwd: string;
  beforeAll(async () => {
    cwd = await mkdtemp(join(tmpdir(), "mix-"));
  });
  afterAll(() => rm(cwd, { recursive: true, force: true }));

  /** FFmpeg that decodes to silence and measures these loudnesses, in turn. */
  function tools(...lufs: number[]) {
    const calls: ProcessRequest[] = [];
    const exec: Exec = async (request) => {
      calls.push(request);
      const out = { code: 0, stdout: "", stderr: "", timedOut: false };
      const last = request.args.at(-1)!;
      if (request.command === "ffprobe")
        return { ...out, durationMs: 1, stdout: "3.0" };
      if (last === "-")
        return {
          ...out,
          durationMs: 1,
          stderr: `Summary:\n Integrated loudness:\n  I: ${lufs.shift()} LUFS\n True peak:\n  Peak: -3.0 dBFS`,
        };
      await writeFile(join(cwd, last), Buffer.from(flat(3, 0).buffer));
      return { ...out, durationMs: 1 };
    };
    const raised = () =>
      calls.flatMap(({ args }) =>
        args.filter((a) => a.startsWith("volume=")).map((a) => a.split(",")[0]),
      );
    return { exec, calls, raised };
  }
  const mix = (exec: Exec) =>
    mixTrack(exec, cwd, {
      voice: "voice",
      sounds: [{ sound: sound(), file: "sound-0" }],
      words: [],
      output: "mix.wav",
    });

  test("is brought to the target, once more when the limiter took some back", async () => {
    const { exec, calls, raised } = tools(-20, -14.8);
    await mix(exec);
    expect(raised()).toEqual(["volume=6.0dB", "volume=0.8dB"]);
    expect(calls.some((c) => c.args.join(" ").includes("alimiter"))).toBe(true);
    expect((await readFile(join(cwd, "mix.wav"))).length).toBeGreaterThan(0);
  });

  test("stays as it is when it is close enough", async () => {
    const { exec, raised } = tools(-14.2);
    await mix(exec);
    expect(raised()).toEqual([]);
  });
});
