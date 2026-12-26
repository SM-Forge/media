import type { RenderTimes } from "../src/render-times.js";
import { EventEmitter } from "node:events";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_BRAND_KIT,
  textsLine,
  transitions,
  type StoryboardVideoProps,
  type TextSample,
} from "@media/scenes";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  buildId,
  encoder,
  localPictures,
  sceneParts,
} from "../src/render-scenes.js";
import { openStore } from "../src/render-store.js";
import { remotionRender } from "../src/render.js";

const renderer = vi.hoisted(() => ({
  selectComposition: vi.fn(),
  openBrowser: vi.fn(),
  renderMedia: vi.fn(),
  combineChunks: vi.fn(),
}));
vi.mock("@remotion/renderer", async (original) => ({
  ...(await original<typeof import("@remotion/renderer")>()),
  ...renderer,
}));
vi.mock("../src/render-clock.js", () => ({ restoreFrameClock: vi.fn() }));
vi.mock("@media/scenes/node", () => ({ renderBundleDir: () => bundle }));
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  availableParallelism: () => 8,
}));

const cuts = [0, 1783, 3890, 6255, 7930, 9600, 12000];
function film(): StoryboardVideoProps {
  return {
    brandKit: structuredClone(DEFAULT_BRAND_KIT),
    zone: { top: 1, bottom: 2, left: 3, right: 4 },
    audioSrc: null,
    storyboard: {
      schemaVersion: 1,
      channelId: "channel",
      language: "en",
      look: "night",
      width: 1080,
      height: 1920,
      fps: 30,
      audio: { assetId: "take", durationMs: 12000 },
      scenes: cuts.slice(1).map((endMs, i) => ({
        id: "s" + i,
        scene: "title-card@1",
        startMs: cuts[i]!,
        endMs,
        props: { title: "Day " + i, subtitle: null },
      })),
      captions: {
        style: "pop",
        words: [{ text: "Day", startMs: 2100, endMs: 2300, highlight: false }],
      },
    },
  };
}

let dir: string, bundle: string, cacheDir: string, output: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "scene-test-"));
  bundle = join(dir, "bundle");
  cacheDir = join(dir, "kept");
  output = join(dir, "out.mp4");
  await mkdir(bundle);
  await writeFile(join(bundle, "code.js"), "first");
  vi.resetAllMocks();
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("FR-RD-2: a part owns whole frames, including the shot coming in", () => {
  test("rounded cuts partition the film, an edit reaches just the following overlap", () => {
    const video = film();
    const parts = sceneParts(video, "build");
    expect(parts.map((p) => p.frames)).toEqual([
      [0, 52],
      [53, 116],
      [117, 187],
      [188, 237],
      [238, 287],
      [288, 359],
    ]);
    video.storyboard.scenes[1]!.props = { title: "Night", subtitle: null };
    const edited = sceneParts(video, "build");
    expect(edited.map((p, i) => p.key !== parts[i]!.key)).toEqual([
      false,
      true,
      true,
      false,
      false,
      false,
    ]);
  });
  const changes: Record<string, (v: StoryboardVideoProps) => void> = {
    id: (v) => (v.storyboard.scenes[1]!.id = "other"),
    scene: (v) => (v.storyboard.scenes[1]!.scene = "code-snippet@1"),
    version: (v) => (v.storyboard.scenes[1]!.scene = "title-card@2"),
    side: (v) => (v.storyboard.scenes[1]!.side = "light"),
    length: (v) => v.storyboard.scenes[1]!.endMs++,
    words: (v) => (v.storyboard.captions.words[0]!.text = "New"),
    timing: (v) => v.storyboard.captions.words[0]!.startMs++,
    highlight: (v) => (v.storyboard.captions.words[0]!.highlight = true),
    mouth: (v) =>
      (v.storyboard.mouthCues = [{ shape: "D", startMs: 2100, endMs: 2200 }]),
    look: (v) => (v.storyboard.look = "bold"),
    sober: (v) => (v.storyboard.sober = true),
    brand: (v) => v.brandKit.radius++,
    zone: (v) => v.zone.left++,
    captions: (v) => (v.storyboard.captions.style = "headline"),
    width: (v) => Object.assign(v.storyboard, { width: 540 }),
    height: (v) => Object.assign(v.storyboard, { height: 960 }),
    fps: (v) => Object.assign(v.storyboard, { fps: 60 }),
    previous: (v) => (v.storyboard.scenes[0]!.props = { title: "Changed" }),
  };
  test.each(Object.keys(changes))("%s changes the key", (name) => {
    const v = film();
    const key = () => sceneParts(v, "build")[1]!.key;
    const before = key();
    changes[name]!(v);
    expect(key()).not.toBe(before);
  });
  test("the actual transition, even when only a much earlier scene determined it", () => {
    const v = film();
    v.storyboard.sober = true;
    const scenes = v.storyboard.scenes;
    const before = sceneParts(v, "build");
    expect(transitions(scenes, true)[3]).toBe("dissolve");
    scenes[1]!.scene = "silence@1";
    expect(transitions(scenes, true)[3]).toBe("cut");
    expect(sceneParts(v, "build")[3]!.key).not.toBe(before[3]!.key);
  });
  test("the outgoing shot can change its entrance without changing the incoming shot's entrance", () => {
    const v = film();
    const scenes = v.storyboard.scenes;
    for (const [i, shot] of scenes.entries())
      Object.assign(shot, {
        id: `s1-${i}`,
        startMs: 2000 * i,
        endMs: 2000 * (i + 1),
      });
    const before = sceneParts(v, "build");
    const previous = transitions(scenes, false);
    scenes[1]!.scene = "silence@1";
    const current = transitions(scenes, false);
    expect(current[2]).not.toBe(previous[2]);
    expect(current[3]).toBe(previous[3]);
    expect(sceneParts(v, "build")[3]!.key).not.toBe(before[3]!.key);
  });
  test("the built files and every encoder option are inputs", async () => {
    const v = film();
    const first = await buildId(bundle);
    const key = sceneParts(v, first)[0]!.key;
    await writeFile(join(bundle, "code.js"), "second");
    expect(sceneParts(v, await buildId(bundle))[0]!.key).not.toBe(key);
    for (const k of Object.keys(encoder))
      expect(sceneParts(v, first, { ...encoder, [k]: null })[0]!.key).not.toBe(
        key,
      );
  });
  test("a renewed URL keeps a part, different bytes invalidate the picture and overlap only", async () => {
    const v = film();
    v.storyboard.scenes[1]!.props = { visual: "image" };
    v.visuals = [
      {
        assetId: "image",
        kind: "image",
        width: 500,
        height: 500,
        shows: "sky",
        source: "https://example.org/",
        credit: null,
        licence: "CC0",
        url: "first",
      },
    ];
    async function keys(byte: number) {
      const local = await localPictures(dir, bundle, v, async () =>
        Uint8Array.of(byte),
      );
      expect(
        await readFile(join(local.serveUrl, local.video.visuals[0]!.url)),
      ).toEqual(Buffer.from([byte]));
      await local.clean();
      return sceneParts(local.video, "build").map((p) => p.key);
    }
    const before = await keys(1);
    v.visuals[0]!.url = "renewed";
    expect(await keys(1)).toEqual(before);
    expect((await keys(2)).map((k, i) => k !== before[i])).toEqual([
      false,
      true,
      true,
      false,
      false,
      false,
    ]);
  });
});

describe("V12-51: a private, disposable store", () => {
  test("700, oldest out by byte limit, expiry at 14 days even on a hit", async () => {
    const store = (await openStore(cacheDir, 130))!;
    expect((await stat(cacheDir)).mode & 0o777).toBe(0o700);
    await writeFile(output, "film");
    const samples = [{ frame: 0, texts: [] }];
    const parts = ["a", "b", "c"].map((letter) => ({
      frames: [0, 4] as [number, number],
      key: letter.repeat(64),
    }));
    for (const p of parts) await store.keep(p, output, samples);
    const [a, b, c] = parts;
    expect(await store.read(a!, output)).toBeUndefined();
    expect(await store.read(b!, output)).toEqual(samples);
    expect(await store.read(c!, output)).toEqual(samples);
    expect(
      (await readdir(cacheDir)).sort((a, b) => a.localeCompare(b)),
    ).toEqual([b!.key, c!.key]);
    await utimes(
      join(cacheDir, b!.key),
      new Date(),
      Date.now() / 1000 - 14 * 86400,
    );
    await writeFile(join(cacheDir, "unfinished.tmp"), "");
    await openStore(cacheDir);
    expect(await readdir(cacheDir)).toEqual([c!.key]);
  });
  test("a public folder, an oversized part, missing samples and a failed write are safe misses", async () => {
    await mkdir(cacheDir, { mode: 0o755 });
    await chmod(cacheDir, 0o755);
    expect(await openStore(cacheDir)).toBeUndefined();
    await chmod(cacheDir, 0o700);
    const store = (await openStore(cacheDir, 1000))!;
    const part = sceneParts(film(), "build")[0]!;
    await writeFile(output, "film");
    await store.keep(part, output, []);
    const texts = Array.from({ length: 11 }, (_, i) => ({
      frame: i * 5,
      texts: [],
    }));
    await writeFile(output, "x".repeat(1000));
    await store.keep(part, output, texts);
    expect(await readdir(cacheDir)).toEqual([]);
    await writeFile(output, "film");
    await rm(cacheDir, { recursive: true });
    await store.keep(part, output, texts);
    expect(await store.read(part, output)).toBeUndefined();
  });
});

describe("FR-RD-4: text samples travel with the exact frames", () => {
  const download = async () => new Uint8Array();
  beforeEach(() => {
    renderer.selectComposition.mockResolvedValue({
      durationInFrames: 360,
      fps: 30,
    });
    renderer.openBrowser.mockImplementation(async () =>
      Object.assign(new EventEmitter(), { close: vi.fn() }),
    );
    const busy = new Set();
    renderer.renderMedia.mockImplementation(
      async ({
        frameRange: [first, last],
        puppeteerInstance,
        concurrency,
        onBrowserLog,
        onProgress,
        outputLocation,
      }) => {
        expect(concurrency).toBe(1);
        if (puppeteerInstance) {
          expect(busy.has(puppeteerInstance)).toBe(false);
          busy.add(puppeteerInstance);
        }
        await writeFile(outputLocation, JSON.stringify([first, last]));
        for (let frame = first; frame <= last; frame++)
          if (frame % 5 === 0)
            onBrowserLog({ text: textsLine({ frame, texts: [] }) });
        onProgress({ progress: 1, renderedFrames: last - first + 1 });
        busy.delete(puppeteerInstance);
      },
    );
  });
  test("redraws an overlap, redraws an unchanged film, and repairs damaged parts", async () => {
    const inputProps = film();
    const run = async (decision: "keep" | "drop" | "skip" = "keep") => {
      renderer.renderMedia.mockClear();
      renderer.openBrowser.mockClear();
      const samples: TextSample[] = [];
      const progress: number[] = [];
      const parts = await remotionRender({
        inputProps,
        output,
        cacheDir,
        download,
        onTexts: (s) => samples.push(s),
        onPercent: (p) => progress.push(p),
      });
      if (decision !== "skip") await parts?.[decision]();
      expect(progress.at(-1)).toBe(100);
      expect(samples.map((s) => s.frame).sort((a, b) => a - b)).toEqual(
        Array.from({ length: 72 }, (_, i) => i * 5),
      );
      return renderer.renderMedia.mock.calls
        .map(([r]) => r.frameRange[0])
        .sort((a, b) => a - b);
    };
    renderer.combineChunks.mockImplementation(async ({ videoFiles }) => {
      const ranges = await Promise.all(
        videoFiles.map(async (f: string) =>
          JSON.parse(await readFile(f, "utf8")),
        ),
      );
      expect(ranges).toEqual(
        sceneParts(inputProps, "build").map((p) => p.frames),
      );
    });
    expect(await run("skip")).toHaveLength(6);
    expect(await readdir(cacheDir)).toEqual([]);
    expect(await run()).toHaveLength(6);
    expect(renderer.openBrowser).toHaveBeenCalledTimes(4);
    inputProps.storyboard.scenes[1]!.props = { title: "After", subtitle: null };
    expect(await run()).toEqual([53, 117]);
    expect(await run()).toHaveLength(6);
    const target = sceneParts(inputProps, await buildId(bundle))[4]!;
    await stat(join(cacheDir, target.key));
    await writeFile(join(cacheDir, target.key), "bad");
    expect(await run("drop")).toEqual([238]);
    expect(await run()).toHaveLength(6);
  });
  // V12-59: only a sound changed, so every part is kept.
  test("a film with every part kept is only joined, unless the owner asked for it", async () => {
    const inputProps = film();
    const joined: string[] = [];
    renderer.combineChunks.mockImplementation(async ({ videoFiles }) => {
      joined.push(
        (
          await Promise.all(
            videoFiles.map((f: string) => readFile(f, "base64")),
          )
        ).join(),
      );
    });
    const run = async (redraw?: boolean) => {
      renderer.renderMedia.mockClear();
      renderer.openBrowser.mockClear();
      const samples: TextSample[] = [];
      const progress: number[] = [];
      const times: RenderTimes[] = [];
      const parts = await remotionRender({
        inputProps,
        output,
        cacheDir,
        download,
        redraw,
        onTexts: (s) => samples.push(s),
        onPercent: (p) => progress.push(p),
        onTimes: (t) => times.push(t),
      });
      await parts!.keep();
      expect(progress.at(-1)).toBe(100);
      expect(samples.map((s) => s.frame).sort((a, b) => a - b)).toEqual(
        Array.from({ length: 72 }, (_, i) => i * 5),
      );
      return {
        drawn: renderer.renderMedia.mock.calls.length,
        times: times[0]!,
        parts: parts!,
      };
    };
    // Nothing kept yet: a new final draws what is missing.
    expect((await run(false)).drawn).toBe(6);
    const same = await run(false);
    expect(same.drawn).toBe(0);
    expect(renderer.openBrowser).not.toHaveBeenCalled();
    expect(renderer.selectComposition).not.toHaveBeenCalled();
    expect(joined[1]).toBe(joined[0]);
    expect(same.times).toMatchObject({
      join: expect.any(Number),
      gaps: [],
      parts: sceneParts(inputProps, "build").map((p) => ({
        frames: p.frames,
        drawn: 0,
        kept: true,
      })),
    });
    expect(await readdir(cacheDir)).toHaveLength(6);
    // Asked for by the owner: all of them, also when one is missing.
    expect((await run(true)).drawn).toBe(6);
    const [key] = await readdir(cacheDir);
    await rm(join(cacheDir, key!));
    expect((await run(true)).drawn).toBe(6);
    await rm(join(cacheDir, key!));
    expect((await run(false)).drawn).toBe(1);
    // An older Studio says nothing: as before.
    expect((await run()).drawn).toBe(6);
    // A finding in a film that was only joined still evicts its parts.
    await (await run(false)).parts.drop();
    expect(await readdir(cacheDir)).toEqual([]);
  });
  test("replaces a browser that Remotion closed during its last scene", async () => {
    const opened: EventEmitter[] = [];
    renderer.openBrowser.mockImplementation(async () => {
      const browser = Object.assign(new EventEmitter(), { close: vi.fn() });
      opened.push(browser);
      return browser;
    });
    const draw = renderer.renderMedia.getMockImplementation()!;
    const closed = new Set<EventEmitter>();
    renderer.renderMedia.mockImplementation(async (request) => {
      const browser = request.puppeteerInstance as EventEmitter;
      expect(closed.has(browser)).toBe(false);
      await draw(request);
      closed.add(browser);
      browser.emit("closed-silent");
    });
    await remotionRender({ inputProps: film(), output, cacheDir, download });
    expect(opened).toHaveLength(6);
    expect(renderer.renderMedia).toHaveBeenCalledTimes(6);
  });
  test("a continuous presenter always renders the whole film", async () => {
    const request = {
      inputProps: { ...film(), presenter: true },
      output,
      cacheDir,
      download,
    };
    await remotionRender(request);
    await remotionRender(request);
    expect(renderer.renderMedia).toHaveBeenCalledTimes(8);
    expect(
      renderer.renderMedia.mock.calls.slice(4).map(([p]) => p.frameRange),
    ).toEqual([
      [0, 89],
      [90, 179],
      [180, 269],
      [270, 359],
    ]);
    expect(await readdir(dir)).toEqual(["bundle"]);
  });
});
