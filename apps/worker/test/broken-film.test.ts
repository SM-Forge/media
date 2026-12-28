import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execProcess, type Exec } from "@media/agents";
import type { BrokenFilm } from "@media/schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  breaksOf,
  expectedOf,
  filmBreaks,
  lookAt,
} from "../src/checks/broken.js";
import { PictureWatch, SMALL } from "../src/checks/picture.js";

// V14-7 (#402, FR-RD-4, ADR-M26): really broken films, made with FFmpeg and
// measured as the worker measures the final.

const SECONDS = 8;
const words = Array.from({ length: 16 }, (_, i) => ({
  text: "word",
  startMs: i * 480 + 100,
  endMs: i * 480 + 540,
  highlight: false,
}));
const expected = {
  frames: SECONDS * 30,
  scenes: [0, 2, 4, 6].map((s) => ({
    startMs: s * 1000,
    endMs: (s + 2) * 1000,
  })),
  words,
};

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "broken-film-"));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

/** A film with a moving picture and a tone for the voice, with what the filters do to it. */
function film(
  name: string,
  { video = "null", audio = "anull", more = [] as string[] } = {},
): string {
  execFileSync(
    "ffmpeg",
    [
      ...["-loglevel", "error", "-y"],
      ...["-f", "lavfi", "-i", `testsrc2=s=270x480:r=30:d=${SECONDS}`],
      ...["-f", "lavfi", "-i", `sine=f=220:r=48000:d=${SECONDS}`],
      ...["-vf", video, "-af", audio],
      ...["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"],
      ...["-c:a", "aac", "-movflags", "+faststart", ...more, name],
    ],
    { cwd: dir },
  );
  return name;
}
const between = (from: number, to: number) =>
  `enable='between(t,${from},${to})'`;
const box = (color: string, from: number, to: number) =>
  `drawbox=t=fill:color=${color}:${between(from, to)}`;
const measure = (name: string, over = {}) =>
  filmBreaks(execProcess, dir, name, { ...expected, ...over });

const FFMPEG = spawnSync("ffmpeg", ["-version"]).status === 0;
describe.runIf(FFMPEG)("a broken film, with the real FFmpeg", () => {
  test("a whole one has nothing", async () => {
    expect(await measure(film("good.mp4"))).toEqual([]);
  });

  test("what good films do is not broken: a fade, a breath, a dark picture with a little light", async () => {
    const name = film("nearly.mp4", {
      video: `${box("black", 2, 2.6)},drawbox=t=fill:color=0x101010:${between(4, 6)},drawbox=x=20:y=100:w=200:h=30:t=2:color=white:${between(4, 6)}`,
      audio: `volume=0:${between(3, 4.2)}`,
    });
    expect(await measure(name)).toEqual([]);
  });

  test.each<[BrokenFilm, number, Parameters<typeof film>[1]]>([
    ["black", 3_000, { video: box("black", 3, 5) }],
    ["silent", 3_000, { audio: `volume=0:${between(3, 5.5)}` }],
    ["silent", 100, { audio: "volume=0" }],
    ["cut_off", 5_000, { more: ["-t", "5"] }],
    ["cut_off", 5_000, { audio: "atrim=0:5" }],
    ["length", 8_000, { audio: "apad=pad_dur=3" }],
    ["missing_scene", 4_000, { video: box("0x6080a0", 4, 6) }],
  ])("%s", async (what, atMs, how) => {
    const found = await measure(film(`${what}-${atMs}.mp4`, how));
    expect(found.map((f) => f.what)).toEqual([what]);
    expect(Math.abs(found[0]!.atMs - atMs)).toBeLessThanOrEqual(150);
  });

  test("a film with more frames than its storyboard has the wrong length", async () => {
    const [found, ...more] = await measure(film("long.mp4"), { frames: 200 });
    expect(found).toEqual({ what: "length", atMs: 6_667 });
    expect(more).toEqual([]);
  });

  test("unreadable: a damaged picture, an end that is not there, and no film at all", async () => {
    const bytes = await readFile(join(dir, film("whole.mp4")));
    const damaged = Buffer.from(bytes);
    damaged.fill(0x5a, damaged.length / 2, damaged.length / 2 + 4_000);
    await writeFile(join(dir, "damaged.mp4"), damaged);
    await writeFile(
      join(dir, "torn.mp4"),
      bytes.subarray(0, bytes.length * 0.6),
    );
    await writeFile(join(dir, "none.mp4"), "not a film");
    for (const name of ["damaged.mp4", "torn.mp4", "none.mp4"])
      expect(await measure(name), name).toEqual([
        { what: "unreadable", atMs: 0 },
      ]);
  });

  test("what could not be measured says nothing about the film: the job fails, and is tried again", async () => {
    const name = film("fine.mp4");
    const but =
      (change: Partial<Awaited<ReturnType<Exec>>>): Exec =>
      async (r) => {
        const did = await execProcess(r);
        return r.args.includes("rawvideo") ? { ...did, ...change } : did;
      };
    // The disk is full, FFmpeg was killed, or it took too long.
    for (const change of [
      { code: 1, stderr: "No space left on device" },
      { code: null },
      { timedOut: true },
    ])
      await expect(
        filmBreaks(but(change), dir, name, expected),
      ).rejects.toThrow("could not be measured");
  });
});

describe("what the measured film says", () => {
  const stripes = Uint8Array.from(
    { length: SMALL.width * SMALL.height },
    (_, i) => ((i % SMALL.width) % 8 < 4 ? 40 : 200),
  );
  const seen = lookAt(stripes);
  const flat = lookAt(new Uint8Array(stripes.length).fill(120));
  const dark = lookAt(new Uint8Array(stripes.length));
  const frames = (n = 240, from = n, to = n, other = seen) =>
    Array.from({ length: n }, (_, i) => (i >= from && i < to ? other : seen));
  const sound = (seconds = 8, from = 0, to = 0) =>
    Int16Array.from({ length: seconds * 8_000 }, (_, i) =>
      i >= from * 8_000 && i < to * 8_000 ? 0 : 8_000,
    );
  test.each([
    ["nothing", [], frames(), sound()],
    ["nothing for a short fade", [], frames(240, 60, 80, dark), sound()],
    ["nothing for a breath", [], frames(), sound(8, 3, 4.2)],
    ["black", [["black", 2_000]], frames(240, 60, 120, dark), sound()],
    ["silent", [["silent", 3_200]], frames(), sound(8, 3.2, 5.5)],
    ["cut_off", [["cut_off", 5_000]], frames(150), sound()],
    ["cut_off", [["cut_off", 5_000]], frames(), sound(5)],
    ["length", [["length", 8_000]], frames(300), sound(10)],
    ["length", [["length", 8_000]], frames(), sound(10)],
    [
      "missing",
      [["missing_scene", 4_000]],
      frames(240, 120, 180, flat),
      sound(),
    ],
  ] as const)("%s", (_, says, picture, voice) => {
    const found = breaksOf(picture, voice, expected);
    expect(found.map((f) => [f.what, f.atMs])).toEqual(says);
  });
  test("a scene too short to judge is left alone", () => {
    const scenes = [{ startMs: 0, endMs: 300 }];
    expect(
      breaksOf(frames(240, 0, 9, flat), sound(), { ...expected, scenes }),
    ).toEqual([]);
  });
});

describe("a dark scene that waits for its words", () => {
  // The levels of real frames of the night and the paper look (2026-12-28), drawn by Remotion.
  const { width, height } = SMALL;
  const picture = (at: (x: number, y: number) => number) =>
    Uint8Array.from({ length: width * height }, (_, i) =>
      at(i % width, Math.floor(i / width)),
    );
  /** The source of a photo, small at the top, with its own shade. */
  const label =
    (under: (x: number, y: number) => number) => (x: number, y: number) => {
      if (y < 26 || y > 31 || x < 32 || x > 75) return under(x, y);
      return y === 26 || y === 31
        ? Math.max(0, under(x, y) - 2)
        : x % 4
          ? 28
          : 150;
    };
  const glow = picture((x, y) => {
    const far = Math.hypot((x - 54) / 52, (y - 82) / 42);
    return x === 40 && y === 97
      ? 34
      : Math.round(5 + 21 * Math.max(0, 1 - far));
  });
  const sky = (x: number, y: number) =>
    (x * 31 + y * 17) % 211 === 0 ? 12 : 3 + (((x >> 4) + (y >> 5)) % 3);
  const words = [
    { text: "answered", startMs: 7_000, endMs: 7_400, highlight: false },
  ];
  const scene = { startMs: 4_000, endMs: 8_000 };
  const film = (dark: Uint8Array) => {
    const drawn = picture((x) => (x % 8 < 4 ? 5 : 200));
    return Array.from({ length: 240 }, (_, i) =>
      lookAt(i >= 120 && i < 210 ? dark : drawn),
    );
  };
  const sound = Int16Array.from({ length: 64_000 }, () => 8_000);
  const says = (dark: Uint8Array) =>
    breaksOf(film(dark), sound, {
      frames: 240,
      scenes: [
        { startMs: 0, endMs: 4_000 },
        { ...scene, fromMs: 7_000 },
      ],
      words,
    }).map((f) => [f.what, f.atMs]);

  test.each([
    ["only the light of the look", glow],
    ["a night sky", picture(sky)],
    ["a night sky with its source", picture(label(sky))],
  ])("%s: it is not black", (_, dark) => {
    expect(says(dark)).toEqual([]);
  });
  test.each([
    ["nothing at all", picture(() => 0)],
    ["only the ground of the look", picture(() => 5)],
    ["only the source of a photo that is not there", picture(label(() => 5))],
    ["the same on the paper look", picture(label(() => 22))],
    [
      "the source and the captions on nothing",
      picture((x, y) =>
        y > 141 && y < 152 ? (x % 3 ? 220 : 0) : label(() => 0)(x, y),
      ),
    ],
    [
      "only the captions",
      picture((x, y) => (y > 141 && y < 152 && x % 3 ? 220 : 0)),
    ],
  ])("%s: it is black", (_, dark) => {
    expect(says(dark)).toEqual([["black", 4_000]]);
  });

  describe("a short black scene between two that are there", () => {
    const drawn = lookAt(picture((x) => (x % 8 < 4 ? 5 : 200)));
    const nothing = lookAt(picture(() => 0));
    const sourced = lookAt(picture(label(() => 5)));
    const short = { startMs: 4_000, endMs: 4_800 };
    const what = (
      at: (i: number) => typeof drawn,
      scenes = [
        { startMs: 0, endMs: 4_000 },
        short,
        { startMs: 4_800, endMs: 8_000 },
      ],
    ) =>
      breaksOf(
        Array.from({ length: 240 }, (_, i) => at(i)),
        sound,
        { frames: 240, scenes, words },
      ).map((f) => [f.what, f.atMs]);
    const within = (i: number, from: number, to: number) => i >= from && i < to;
    test("it is missing, also with the source of its photo", () => {
      for (const dark of [nothing, sourced])
        expect(what((i) => (within(i, 120, 144) ? dark : drawn))).toEqual([
          ["missing_scene", 4_000],
        ]);
    });
    test("not said twice when it is part of a stretch said to be black", () => {
      expect(what((i) => (within(i, 120, 160) ? nothing : drawn))).toEqual([
        ["black", 4_000],
      ]);
    });
    test("said beside a stretch somewhere else that is black", () => {
      expect(
        what((i) =>
          within(i, 20, 60) || within(i, 120, 144) ? nothing : drawn,
        ),
      ).toEqual([
        ["black", 667],
        ["missing_scene", 4_000],
      ]);
    });
    test("a fade in a longer scene is none", () => {
      expect(what((i) => (within(i, 60, 80) ? nothing : drawn))).toEqual([]);
    });
  });

  test("a repair is not spent on it: almost empty is a remark, nothing at all a fault", () => {
    const redo = (grey: Uint8Array) => {
      const watch = new PictureWatch();
      const rgb = Uint8Array.from(
        { length: grey.length * 3 },
        (_, i) => grey[Math.floor(i / 3)]!,
      );
      for (let i = 0; i < 60; i += 1) watch.next(rgb);
      return watch.end().map((f) => f.redo);
    };
    expect(redo(picture(sky))).toEqual([undefined]);
    expect(redo(picture(() => 5))).toEqual(["final"]);
  });

  test("its words may come late; a scene in which nothing ever comes is missing", () => {
    const waits = (scene: string, on: string | null) =>
      expectedOf(
        {
          scene,
          startMs: 4_000,
          endMs: 8_000,
          props: { text: "Nobody answered.", on },
        },
        words,
      ).fromMs;
    expect(waits("silence@2", "answered")).toBe(6_960);
    // It opens at once, is no such scene, or its word is not said there.
    expect(waits("silence@2", null)).toBeUndefined();
    expect(waits("photo@2", "answered")).toBeUndefined();
    expect(waits("silence@2", "burst")).toBeUndefined();

    const ground = lookAt(picture((x, y) => 200 + Math.round((x + y) / 30)));
    const text = lookAt(picture((x) => (x % 8 < 4 ? 5 : 200)));
    const scenes = (fromMs?: number) => [
      { startMs: 0, endMs: 4_000 },
      { ...scene, fromMs },
    ];
    const seen = (from: number) =>
      Array.from({ length: 240 }, (_, i) =>
        i >= 120 && i < from ? ground : text,
      );
    const what = (from: number, fromMs?: number) =>
      breaksOf(seen(from), sound, {
        frames: 240,
        scenes: scenes(fromMs),
        words,
      }).map((f) => f.what);
    expect(what(230, 7_400)).toEqual([]);
    expect(what(230)).toEqual(["missing_scene"]);
    expect(what(240, 6_960)).toEqual(["missing_scene"]);
  });
});

test("a tool that cannot read the file twice calls it unreadable; one that is not there does not", async () => {
  const said = (
    code: number | null,
    stderr = "",
  ): Awaited<ReturnType<Exec>> => ({
    ...{ code, stderr, stdout: "", timedOut: false, durationMs: 1 },
  });
  const bad: Exec = async (r) =>
    r.args[0] === "-version" ? said(0) : said(1, "Invalid data");
  expect(await filmBreaks(bad, dir, "x.mp4", expected)).toEqual([
    { what: "unreadable", atMs: 0 },
  ]);
  const once: Exec = async (r) =>
    r.args.includes("rawvideo") ? said(1, "No space left") : said(0);
  await expect(filmBreaks(once, dir, "x.mp4", expected)).rejects.toThrow(
    "could not be measured",
  );
  await expect(
    filmBreaks(async () => said(1, "not found"), dir, "x.mp4", expected),
  ).rejects.toThrow("exited with 1");
});

test("without a voice nothing is silent, and each fault is said once", () => {
  const frames = Array.from({ length: 240 }, () =>
    lookAt(new Uint8Array(SMALL.width * SMALL.height)),
  );
  const quiet = new Int16Array(8 * 8_000);
  expect(breaksOf(frames, quiet, { ...expected, words: [] })).toEqual([
    { what: "black", atMs: 0 },
  ]);
});
