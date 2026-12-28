import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execProcess, type Exec } from "@media/agents";
import type { BrokenFilm } from "@media/schema";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { breaksOf, filmBreaks, lookAt } from "../src/checks/broken.js";
import { SMALL } from "../src/checks/picture.js";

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
