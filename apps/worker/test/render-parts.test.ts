import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { textsLine, type StoryboardVideoProps } from "@media/scenes";
import type { RenderTimes } from "../src/index.js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// V12-38: how the film and the stills are shared out, with a stand-in for
// Remotion. The real one draws in final.render.test.ts (opt-in).
const remotion = vi.hoisted(() => ({
  combineChunks: vi.fn(),
  openBrowser: vi.fn(),
  renderMedia: vi.fn(),
  renderStill: vi.fn(),
  selectComposition: vi.fn(),
}));
vi.mock("@remotion/renderer", async (original) => ({
  ...(await original<typeof import("@remotion/renderer")>()),
  ...remotion,
}));
vi.mock("@media/scenes/node", () => ({ renderBundleDir: () => "/bundle" }));
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  availableParallelism: () => 8,
}));
const { remotionRender, remotionStill, remotionStills } =
  await import("../src/index.js");

interface Part {
  frameRange: [number, number];
  concurrency: number;
  outputLocation: string;
  onProgress: (p: { progress: number; renderedFrames: number }) => void;
  cancelSignal: (stop: () => void) => void;
}
const inputProps = {} as StoryboardVideoProps;
let dir: string;

/** A part that is drawn at once. */
const draws = async (part: Part) => {
  await writeFile(part.outputLocation, "part");
  const [first, last] = part.frameRange;
  part.onProgress({ progress: 1, renderedFrames: last - first + 1 });
};
/** A part that goes on until it is told to stop, as Remotion does. */
const untilStopped = async (part: Part) => {
  await writeFile(part.outputLocation, "half a part");
  await new Promise((_, reject) =>
    part.cancelSignal(() => reject(new Error("renderMedia() got cancelled"))),
  );
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "render-parts-"));
  vi.resetAllMocks();
  remotion.selectComposition.mockResolvedValue({
    durationInFrames: 1000,
    fps: 30,
  });
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("the film", () => {
  test("the texts on screen come back from the browsers, when they are asked for (V12-47)", async () => {
    const said: string[] = [];
    remotion.renderMedia.mockImplementation(async (part) => {
      const { onBrowserLog } = part as {
        onBrowserLog: (log: { text: string }) => void;
      };
      onBrowserLog({ text: "a warning of React" });
      onBrowserLog({
        text: textsLine({ frame: part.frameRange[0], texts: [] }),
      });
      await draws(part);
    });
    const film = { inputProps, output: join(dir, "film.mp4") };
    await remotionRender({ ...film, onTexts: (s) => said.push(`${s.frame}`) });
    await remotionRender(film);
    expect(said).toEqual(["0", "250", "500", "750"]);
    const asked = remotion.renderMedia.mock.calls.map(
      ([p]) => p.inputProps.reportTexts,
    );
    expect(new Set(asked.slice(0, 4))).toEqual(new Set([true]));
    expect(new Set(asked.slice(4))).toEqual(new Set([false]));
  });

  test("each browser draws its part in one tab, then the parts are joined", async () => {
    remotion.renderMedia.mockImplementation(draws);
    let joined: string[] = [];
    remotion.combineChunks.mockImplementation(
      async ({ videoFiles }: { videoFiles: string[] }) => {
        expect(videoFiles.every((f) => existsSync(f))).toBe(true);
        joined = videoFiles;
      },
    );
    const percents: number[] = [];
    const times: RenderTimes[] = [];
    await remotionRender({
      inputProps,
      output: join(dir, "film.mp4"),
      onPercent: (p) => percents.push(p),
      onTimes: (t) => times.push(t),
    });
    const parts = remotion.renderMedia.mock.calls.map(([p]) => p as Part);
    expect(parts.map((p) => p.frameRange)).toEqual([
      [0, 249],
      [250, 499],
      [500, 749],
      [750, 999],
    ]);
    expect(parts.map((p) => p.concurrency)).toEqual([1, 1, 1, 1]);
    // In the order of the film, whichever was ready first.
    expect(joined).toEqual(parts.map((p) => p.outputLocation));
    expect(remotion.combineChunks).toHaveBeenCalledWith(
      expect.objectContaining({
        outputLocation: join(dir, "film.mp4"),
        framesPerChunk: 250,
        compositionDurationInFrames: 1000,
        fps: 30,
      }),
    );
    expect(percents).toEqual([25, 50, 75, 100]);
    // V12-42: told once, part by part.
    expect(times).toHaveLength(1);
    expect(times[0]).toMatchObject({
      join: expect.any(Number),
      gaps: [],
      parts: parts.map((p) => ({ frames: p.frameRange, drawn: 250 })),
    });
    expect(await readdir(dir)).toEqual([]);
  });

  test("a part that fails stops the others, and its reason is told", async () => {
    remotion.renderMedia.mockImplementation(async (part: Part) => {
      if (part.frameRange[0] !== 500) return untilStopped(part);
      throw new Error("a picture did not load");
    });
    const times: RenderTimes[] = [];
    await expect(
      remotionRender({
        inputProps,
        output: join(dir, "film.mp4"),
        onTimes: (t) => times.push(t),
      }),
    ).rejects.toThrow("a picture did not load");
    expect(times).toMatchObject([
      { join: null, parts: [0, 1, 2, 3].map(() => ({ drawn: 0 })) },
    ]);
    expect(remotion.combineChunks).not.toHaveBeenCalled();
    expect(await readdir(dir)).toEqual([]);
  });

  test("a cancelled job stops every part (FR-PL-10)", async () => {
    const abort = new AbortController();
    remotion.renderMedia.mockImplementation(untilStopped);
    const film = remotionRender({
      inputProps,
      output: join(dir, "film.mp4"),
      signal: abort.signal,
    });
    await vi.waitFor(async () => expect(await readdir(dir)).toHaveLength(4));
    abort.abort(new Error("the owner stopped it"));
    await expect(film).rejects.toThrow("the owner stopped it");
    expect(remotion.combineChunks).not.toHaveBeenCalled();
    expect(await readdir(dir)).toEqual([]);
  });
});

describe("the stills", () => {
  const request = { inputProps, scale: 0.36 };

  test("one tab per browser, and the names follow the asked order", async () => {
    const busy = new Map<object, number>();
    const browsers: { close: ReturnType<typeof vi.fn> }[] = [];
    remotion.openBrowser.mockImplementation(async () => {
      const browser = { close: vi.fn() };
      browsers.push(browser);
      return browser;
    });
    remotion.renderStill.mockImplementation(
      async ({ puppeteerInstance }: { puppeteerInstance: object }) => {
        const tabs = (busy.get(puppeteerInstance) ?? 0) + 1;
        expect(tabs).toBe(1);
        busy.set(puppeteerInstance, tabs);
        await new Promise((r) => setTimeout(r, 1));
        busy.set(puppeteerInstance, tabs - 1);
      },
    );
    await remotionStills({ ...request, frames: [9, 3, 7, 1, 5], dir });
    expect(browsers).toHaveLength(3);
    for (const browser of browsers)
      expect(browser.close).toHaveBeenCalledTimes(1);
    const drawn = remotion.renderStill.mock.calls.map(([s]) => [
      s.frame,
      s.output,
    ]);
    expect(drawn.toSorted((a, b) => (a[1] < b[1] ? -1 : 1))).toEqual(
      [9, 3, 7, 1, 5].map((frame, i) => [frame, join(dir, `0${i}.jpg`)]),
    );
  });

  test("two storyboards at once draw one after the other", async () => {
    let open = 0;
    let most = 0;
    remotion.openBrowser.mockImplementation(async () => {
      most = Math.max(most, (open += 1));
      return { close: async () => void (open -= 1) };
    });
    remotion.renderStill.mockImplementation(
      () => new Promise((r) => setTimeout(r, 2)),
    );
    const frames = [1, 2, 3];
    await Promise.all(
      [1, 2].map(() => remotionStills({ ...request, frames, dir })),
    );
    expect(most).toBe(3);
    // One that was stopped while it waited opens nothing.
    remotion.openBrowser.mockClear();
    const signal = AbortSignal.abort(new Error("stopped"));
    await expect(
      remotionStills({ ...request, frames, dir, signal }),
    ).rejects.toThrow("stopped");
    expect(remotion.openBrowser).not.toHaveBeenCalled();
  });

  test("no more browsers than stills, closed after a failure too", async () => {
    const close = vi.fn();
    remotion.openBrowser.mockResolvedValue({ close });
    remotion.renderStill.mockRejectedValue(new Error("no picture"));
    await expect(
      remotionStills({ ...request, frames: [4], dir }),
    ).rejects.toThrow("no picture");
    expect(remotion.openBrowser).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  test("the cover is one PNG of the asked frame", async () => {
    await remotionStill({ inputProps, frame: 45, output: "/cover.png" });
    expect(remotion.renderStill).toHaveBeenCalledWith(
      expect.objectContaining({
        frame: 45,
        output: "/cover.png",
        imageFormat: "png",
      }),
    );
  });
});
