import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec } from "@media/agents";
import type { CaptionWord, HeardSound } from "@media/schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { checkFilm } from "../src/checks/film.js";
import { PictureWatch, SMALL } from "../src/checks/picture.js";
import { soundCoverage, soundFindings } from "../src/checks/sound.js";
import { wordFindings } from "../src/checks/words.js";

// V12-46 (FR-RD-4): what a viewer would notice in the finished film.

/** A script, half a second a word. */
const spoken = (text: string): CaptionWord[] =>
  text.split(" ").map((word, i) => ({
    text: word,
    startMs: i * 500,
    endMs: i * 500 + 450,
    highlight: false,
  }));
const heard = (text: string) =>
  text
    .split(" ")
    .filter(Boolean)
    .map((word) => ({ text: word }));

describe("the words", () => {
  const find = (said: string, listened: string, language: "en" | "fr" = "en") =>
    wordFindings(spoken(said), heard(listened), language);

  test("another spelling of what was said is not a finding", () => {
    for (const [said, listened] of [
      ["He sold a web page.", "he sold a webpage"],
      ["Four hundred pixels, sold.", "400 pixels sold."],
      ["One thousand people came.", "1000 people came"],
      ["He asked $85 a day.", "He asked 85 dollars a day."],
      ["About 3% of it broke.", "about three percent of it broke"],
      ["Back in nineteen seventy-seven, it left.", "Back in 1977 it left."],
      ["Across the lawn they went.", "Across the long they went"],
      ["Then a truck came.", "Then the truck came."],
    ] as const)
      expect(find(said, listened), said).toEqual([]);
  });

  test("words that are lost, at their moment", () => {
    expect(find("They paved the wrong path twice.", "They paved the")).toEqual([
      {
        check: "words",
        atMs: 1_500,
        what: "“wrong path twice.” cannot be heard.",
        redo: "voice",
      },
    ]);
    // A short word whisper leaves out is nothing.
    expect(find("They paved it all.", "They paved all.")).toEqual([]);
  });

  test("words that sound like something else", () => {
    expect(
      find("Look where people really walk today.", "Look the pushing today"),
    ).toEqual([
      {
        check: "words",
        atMs: 500,
        what: "“where people really walk” sounds like “the pushing”.",
      },
    ]);
  });

  test("a voice nobody wrote", () => {
    expect(
      find("The path is gone.", "The path someone wanted to wave is gone."),
    ).toEqual([
      {
        check: "words",
        atMs: 1_000,
        what: "“someone wanted to wave” is heard, and is not in the script.",
      },
    ]);
    expect(find("The path is gone.", "The path is gone. Thank you.")).toEqual(
      [],
    );
    expect(find("Gone.", "")).toEqual([]);
  });

  test("a long loss is cut short, and figures are only read in English", () => {
    const long = Array.from({ length: 40 }, () => "nothing").join(" ");
    const [found] = find(`Say ${long} now.`, "Say now.");
    expect(found!.what.length).toBeLessThan(120);
    expect(
      find("Quatre cents pixels vendus.", "400 pixels vendus", "fr"),
    ).toEqual([
      {
        check: "words",
        atMs: 0,
        what: "“Quatre cents” sounds like “400”.",
      },
    ]);
  });
});

const { width: W, height: H } = SMALL;
/** A frame of stripes; `shift` moves them. */
function stripes(shift: number): Uint8Array {
  const rgb = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y += 1)
    for (let x = 0; x < W; x += 1)
      rgb.fill(
        (x + shift) % 8 < 4 ? 210 : 40,
        (y * W + x) * 3,
        (y * W + x + 1) * 3,
      );
  return rgb;
}
const grey = () => new Uint8Array(W * H * 3).fill(128);

describe("the picture", () => {
  const look = (frames: Iterable<Uint8Array>) => {
    const watch = new PictureWatch();
    for (const frame of frames) watch.next(frame);
    return watch.end();
  };
  const moving = (n: number, from = 0) =>
    Array.from({ length: n }, (_, i) => stripes(from + Math.floor(i / 3)));
  const still = (n: number) => Array.from({ length: n }, () => stripes(0));

  test("a picture that moves, holds for a moment or fades is fine", () => {
    expect(
      look([
        ...moving(60),
        ...still(40),
        ...moving(30, 1),
        ...Array.from({ length: 9 }, grey),
        ...moving(30),
      ]),
    ).toEqual([]);
  });

  test("one where nothing moves", () => {
    expect(look([...moving(30), ...still(75), ...moving(30, 1)])).toEqual([
      {
        check: "picture",
        atMs: expect.closeTo(1_000, -2),
        what: "Nothing moves for 2.5 s.",
      },
    ]);
    // Also when the film ends on it.
    expect(look([...moving(30), ...still(75)])).toHaveLength(1);
  });

  test("an empty one is said once", () => {
    const empty = Array.from({ length: 60 }, grey);
    expect(look([...moving(30), ...empty, ...moving(30)])).toEqual([
      {
        check: "picture",
        atMs: 1_000,
        what: "The picture is empty for 2.0 s.",
        redo: "final",
      },
    ]);
    expect(look([...moving(30), ...empty])).toHaveLength(1);
  });

  test("a part that is missing for a frame, once a moment", () => {
    const broken = () => {
      const rgb = stripes(0);
      for (let y = 16; y < 64; y += 1)
        rgb.fill(0, (y * W + 16) * 3, (y * W + 64) * 3);
      return rgb;
    };
    const small = () => {
      const rgb = stripes(0);
      for (let y = 16; y < 32; y += 1)
        rgb.fill(0, (y * W + 16) * 3, (y * W + 32) * 3);
      return rgb;
    };
    expect(
      look([
        ...still(6),
        broken(),
        ...still(4),
        broken(),
        ...still(3),
        small(),
        ...still(3),
      ]),
    ).toEqual([
      {
        check: "picture",
        atMs: 200,
        what: "A part of the picture is missing for a moment.",
        redo: "final",
      },
    ]);
  });
});

/** A tone of `seconds`, in stereo. */
const tone = (seconds: number, level: number | ((s: number) => number)) =>
  Float32Array.from({ length: seconds * 48_000 * 2 }, (_, i) => {
    const s = Math.floor(i / 2) / 48_000;
    const own = typeof level === "number" ? level : level(s);
    return own * Math.sin(2 * Math.PI * 220 * s);
  });

describe("the sound", () => {
  const words = spoken(
    "They paved the path. Nobody used it again. Why was that?",
  );
  const effect = (startMs: number, gainDb: number, level = 0.3) => ({
    sound: {
      assetId: "6f1c1b7e-0000-4000-8000-0000000000e1",
      startMs,
      durationMs: 600,
      gainDb,
    } satisfies HeardSound,
    samples: tone(0.6, level),
  });

  test("an effect under the voice is fine, and so is a loud one in a silence", () => {
    const voice = tone(8, 0.3);
    expect(
      soundFindings({ voice, effects: [effect(1_000, -8)] }, words),
    ).toEqual([]);
    expect(
      soundFindings({ voice, effects: [effect(6_500, 0, 0.9)] }, words),
    ).toEqual([]);
  });

  test("an effect as loud as the voice", () => {
    expect(
      soundFindings(
        {
          voice: tone(8, 0.3),
          effects: [effect(-100, 0, 0.9), effect(1_000, -30)],
        },
        words,
      ),
    ).toEqual([
      {
        check: "sound",
        atMs: 0,
        what: "A sound effect is as loud as the voice, and may cover it.",
        redo: "preview",
      },
    ]);
  });

  test("V12-60 (FR-SD-3): a passing sound, a hit in silence and a single loud step keep their levels", () => {
    const coverage = soundCoverage(words);
    const voice = tone(8, 0.3);
    const hit = effect(1_000, 0, 0.9);
    const shortPeak = tone(0.6, (s) => (s < 0.1 ? 0.9 : 0.1));
    expect(coverage(hit.sound)?.(voice, shortPeak)).toBeUndefined();
    expect(coverage({ ...hit.sound, startMs: 6_500 })).toBeUndefined();
    expect(
      coverage({ ...hit.sound, gainDb: -8 })?.(voice, hit.samples),
    ).toBeUndefined();
  });

  test("a closing swell stays under speech, but a louder recording can cover it (V12-56)", () => {
    const captions = [
      { text: "Story.", startMs: 2000, endMs: 2300, highlight: false },
      { text: "Ending.", startMs: 2800, endMs: 3100, highlight: false },
    ];
    const voice = tone(5, (s) =>
      (s >= 2 && s < 2.3) || (s >= 2.8 && s < 3.1) ? 0.1 : 0,
    );
    const closing = {
      sound: { ...effect(1300, -17).sound, durationMs: 2900, goesOn: true },
      samples: tone(2.9, (s) => 0.45 * Math.sin((Math.PI * s) / 2.9) ** 1.2),
    };
    expect(soundFindings({ voice, effects: [closing] }, captions)).toEqual([]);
    const tooLoud = { ...closing, sound: { ...closing.sound, gainDb: 0 } };
    expect(soundFindings({ voice, effects: [tooLoud] }, captions)).toEqual([
      expect.objectContaining({
        check: "sound",
        what: expect.stringContaining("may cover it"),
      }),
    ]);
    const fit = soundCoverage(captions)(tooLoud.sound)!(
      voice,
      closing.samples,
    )!;
    expect(fit.gainDb).toBeLessThan(-8);
    const adjusted = {
      ...closing,
      sound: { ...closing.sound, gainDb: fit.gainDb },
    };
    expect(soundFindings({ voice, effects: [adjusted] }, captions)).toEqual([]);
  });

  test("a phrase much louder or quieter than the others", () => {
    const voice = (level: number) => ({
      voice: tone(8, (s) => (s >= 2 && s < 4 ? level : 0.1)),
      effects: [],
    });
    expect(soundFindings(voice(0.15), words)).toEqual([]);
    expect(soundFindings(voice(0.03), words)).toEqual([
      {
        check: "sound",
        atMs: 2_000,
        what: "The voice is much quieter than usual: “Nobody used it again.”",
      },
    ]);
    expect(soundFindings(voice(0.4), words)[0]!.what).toContain("louder");
    expect(soundFindings(voice(0.4), words.slice(0, 2))).toEqual([]);
  });
});

describe("the film", () => {
  let cwd: string;
  beforeAll(async () => {
    cwd = await mkdtemp(join(tmpdir(), "film-checks-"));
  });
  afterAll(() => rm(cwd, { recursive: true, force: true }));

  const words = spoken("They paved the path.");
  const film = {
    file: "final.mp4",
    words,
    language: "en" as const,
    tracks: { voice: tone(2, 0.3), effects: [] },
    texts: [{ frame: 0, texts: [] }],
  };
  /** FFmpeg writes a second of a still picture; whisper hears the first two words. */
  const exec: Exec = async ({ command, args, cwd: dir }) => {
    const out = args.at(-1)!;
    if (out === "small.rgb") {
      const one = stripes(0);
      const rgb = new Uint8Array(one.length * 60);
      for (let i = 0; i < 60; i += 1) rgb.set(one, i * one.length);
      await writeFile(join(dir, out), rgb);
    }
    if (out === "half.rgb") await writeFile(join(dir, out), "");
    if (command === "whisper-cli")
      await writeFile(
        join(dir, "words.json"),
        JSON.stringify({
          transcription: ["They", "paved"].map((text, i) => ({
            text,
            offsets: { from: i * 500, to: i * 500 + 450 },
          })),
        }),
      );
    return { code: 0, stdout: "", stderr: "", timedOut: false, durationMs: 1 };
  };
  const signal = new AbortController().signal;

  test("every finding, in the order of the film", async () => {
    const unable: string[] = [];
    expect(
      await checkFilm(exec, cwd, film, {
        whisperModel: "/models/ggml-small.bin",
        signal,
        unable: (check) => unable.push(check),
      }),
    ).toEqual({
      ran: ["words", "picture", "text", "sound"],
      findings: [
        { check: "picture", atMs: 0, what: "Nothing moves for 2.0 s." },
        {
          check: "words",
          atMs: 1_000,
          what: "“the path.” cannot be heard.",
          redo: "voice",
        },
      ],
    });
    expect(unable).toEqual([]);
  });

  test("a check that cannot run says why, and the others go on", async () => {
    const unable: string[][] = [];
    const broken: Exec = async (request) => ({
      ...(await exec(request)),
      code: 1,
      stderr: "no such filter",
    });
    expect(
      await checkFilm(broken, cwd, film, {
        whisperModel: undefined,
        signal,
        unable: (...said) => unable.push(said),
      }),
    ).toEqual({ ran: ["sound"], findings: [] });
    expect(unable).toEqual([
      ["words", "WHISPER_MODEL is not set"],
      ["picture", "ffmpeg exited with 1: no such filter"],
      ["text", "ffmpeg exited with 1: no such filter"],
    ]);
  });

  test("a cancelled job stops there (FR-PL-10)", async () => {
    await expect(
      checkFilm(exec, cwd, film, {
        whisperModel: undefined,
        signal: AbortSignal.abort(),
        unable: () => undefined,
      }),
    ).rejects.toThrow(/abort/i);
  });
});
