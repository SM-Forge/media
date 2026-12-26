import { rm } from "node:fs/promises";
import { availableParallelism, loadavg } from "node:os";
import { join } from "node:path";
import {
  combineChunks,
  ensureBrowser,
  makeCancelSignal,
  openBrowser,
  renderMedia,
  renderStill,
  selectComposition,
} from "@remotion/renderer";
import {
  readTextsLine,
  STORYBOARD_COMPOSITION_ID,
  type StoryboardVideoProps,
  type TextSample,
} from "@media/scenes";
import { renderBundleDir } from "@media/scenes/node";
import {
  PartWatch,
  stopwatch,
  type PartTimes,
  type RenderTimes,
} from "./render-times.js";

export interface RenderRequest {
  inputProps: StoryboardVideoProps;
  /** Absolute path of the MP4 to write. */
  output: string;
  /** Aborted: the render stops (FR-PL-10). */
  signal?: AbortSignal | undefined;
  /** How much of the video is rendered, as Remotion measures it. */
  onPercent?: ((percent: number) => void) | undefined;
  /** Where the time went, told once at the end, also when the render failed. */
  onTimes?: ((times: RenderTimes) => void) | undefined;
  /** The texts on screen, frame by frame but in no order; asking for them makes the film report them. */
  onTexts?: ((sample: TextSample) => void) | undefined;
}
export type Render = (request: RenderRequest) => Promise<void>;

/** T4 finding 1: on macOS 27 the default headless shell never draws; Chrome for Testing does. */
export const chromeModeFor = (platform: NodeJS.Platform) =>
  platform === "darwin"
    ? ("chrome-for-testing" as const)
    : ("headless-shell" as const);

/** The browser of the render, which also pictures source pages (FR-RS-2). */
export async function chromePath(): Promise<string> {
  const browser = await ensureBrowser({
    chromeMode: chromeModeFor(process.platform),
  });
  if (!("path" in browser)) throw new Error("no browser is installed");
  return browser.path;
}

/** One frame may take this long before the render fails (T4: a stall once hit the default). */
export const FRAME_TIMEOUT_MS = 120_000;

/**
 * Browsers that draw at the same time, each with one tab. Never several tabs
 * in one browser: Chrome then photographs frames that miss a block or a whole
 * label, more often the busier the computer is (V12-38).
 */
export const browsersFor = (cores: number) =>
  Math.max(1, Math.min(4, Math.floor(cores / 2)));

/** The film cut in one part per browser: [first, last] frames, all of `size` but the last. */
export function filmParts(
  frames: number,
  browsers: number,
): { size: number; ranges: [number, number][] } {
  const size = Math.ceil(frames / browsers);
  const ranges: [number, number][] = [];
  for (let first = 0; first < frames; first += size)
    ranges.push([first, Math.min(frames, first + size) - 1]);
  return { size, ranges };
}

/**
 * The final render (TRD §7, §8; T4): the prebuilt bundle's Storyboard
 * composition, H.264 yuv420p BT.709, without sound. Each browser draws its
 * part of the film, then the parts are joined without encoding them again.
 */
export const remotionRender: Render = async ({
  inputProps: video,
  output,
  signal,
  onPercent,
  onTimes,
  onTexts,
}) => {
  const inputProps = { ...video, reportTexts: onTexts !== undefined };
  const load = Number(loadavg()[0]!.toFixed(1));
  const opening = stopwatch();
  const serveUrl = renderBundleDir();
  const chromeMode = chromeModeFor(process.platform);
  const composition = await selectComposition({
    serveUrl,
    id: STORYBOARD_COMPOSITION_ID,
    inputProps,
    chromeMode,
    timeoutInMilliseconds: FRAME_TIMEOUT_MS,
  });
  const open = opening();
  signal?.throwIfAborted();
  const { cancelSignal, cancel } = makeCancelSignal();
  signal?.addEventListener("abort", cancel, { once: true });
  const { durationInFrames, fps } = composition;
  const { size, ranges } = filmParts(
    durationInFrames,
    browsersFor(availableParallelism()),
  );
  const files = ranges.map((_, i) => `${output}.part${i}.ts`);
  const drawn = ranges.map(() => 0);
  const watches: PartWatch[] = [];
  const times: PartTimes[] = [];
  let join: number | null = null;
  try {
    const parts = await Promise.allSettled(
      ranges.map(async (frameRange, i) => {
        const watch = new PartWatch(frameRange);
        watches[i] = watch;
        try {
          await renderMedia({
            composition,
            serveUrl,
            inputProps,
            chromeMode,
            cancelSignal,
            frameRange,
            concurrency: 1,
            onBrowserLog: ({ text }) => {
              const sample = onTexts && readTextsLine(text);
              if (sample) onTexts(sample);
            },
            onProgress: ({ progress, renderedFrames }) => {
              watch.progress(renderedFrames);
              drawn[i] = progress * (frameRange[1] - frameRange[0] + 1);
              const done = drawn.reduce((sum, n) => sum + n, 0);
              onPercent?.(Math.floor((done / durationInFrames) * 100));
            },
            codec: "h264-ts",
            muted: true,
            pixelFormat: "yuv420p",
            colorSpace: "bt709",
            crf: 18,
            x264Preset: "medium",
            outputLocation: files[i]!,
            timeoutInMilliseconds: FRAME_TIMEOUT_MS,
          });
        } catch (error) {
          // The film needs every part: the others stop too.
          cancel();
          throw error;
        } finally {
          times[i] = watch.end();
        }
      }),
    );
    signal?.throwIfAborted();
    const failed = parts.filter((p) => p.status === "rejected");
    // The first cause, not the "cancelled" of the parts it stopped.
    if (failed.length > 0)
      throw (
        failed.find((p) => !isCancelled(p.reason))?.reason ?? failed[0]!.reason
      );
    const joining = stopwatch();
    await combineChunks({
      outputLocation: output,
      videoFiles: files,
      audioFiles: [],
      codec: "h264",
      fps,
      framesPerChunk: size,
      compositionDurationInFrames: durationInFrames,
      preferLossless: false,
      cancelSignal,
    });
    join = joining();
  } finally {
    onTimes?.({
      load,
      open,
      parts: times,
      join,
      gaps: watches.flatMap((w) => w.gaps),
    });
    signal?.removeEventListener("abort", cancel);
    await Promise.all(files.map((file) => rm(file, { force: true })));
  }
};

const isCancelled = (error: unknown) =>
  error instanceof Error && error.message.includes("got cancelled");

export interface StillRequest {
  inputProps: StoryboardVideoProps;
  frame: number;
  /** Absolute path of the PNG to write. */
  output: string;
}
export type Still = (request: StillRequest) => Promise<void>;

/** One frame of the same composition as a PNG (TRD §7 `publish_pack` cover). */
export const remotionStill: Still = async ({ inputProps, frame, output }) => {
  const serveUrl = renderBundleDir();
  const chromeMode = chromeModeFor(process.platform);
  const composition = await selectComposition({
    serveUrl,
    id: STORYBOARD_COMPOSITION_ID,
    inputProps,
    chromeMode,
    timeoutInMilliseconds: FRAME_TIMEOUT_MS,
  });
  await renderStill({
    composition,
    serveUrl,
    inputProps,
    chromeMode,
    frame,
    imageFormat: "png",
    output,
    timeoutInMilliseconds: FRAME_TIMEOUT_MS,
  });
};

export interface StillsRequest {
  inputProps: StoryboardVideoProps;
  frames: readonly number[];
  /** The part of the full size, e.g. 0.36. */
  scale: number;
  /** The folder that gets `00.jpg`, `01.jpg`, … in the order of `frames`. */
  dir: string;
  signal?: AbortSignal | undefined;
}
export type Stills = (request: StillsRequest) => Promise<void>;

/** Browsers that draw stills at the same time: the Mac may be rendering too. */
const STILL_BROWSERS = 3;

/** Several moments of one composition, small (V12-27); one tab per browser, as in the film. */
export const remotionStills: Stills = async ({
  inputProps,
  frames,
  scale,
  dir,
  signal,
}) => {
  const serveUrl = renderBundleDir();
  const chromeMode = chromeModeFor(process.platform);
  const shared = {
    serveUrl,
    inputProps,
    chromeMode,
    timeoutInMilliseconds: FRAME_TIMEOUT_MS,
  };
  const composition = await selectComposition({
    ...shared,
    id: STORYBOARD_COMPOSITION_ID,
  });
  const waiting = [...frames.entries()];
  await Promise.all(
    Array.from(
      { length: Math.min(STILL_BROWSERS, frames.length) },
      async () => {
        const browser = await openBrowser("chrome", { chromeMode });
        try {
          for (let next = waiting.shift(); next; next = waiting.shift()) {
            signal?.throwIfAborted();
            const [i, frame] = next;
            await renderStill({
              ...shared,
              puppeteerInstance: browser,
              composition,
              frame,
              scale,
              imageFormat: "jpeg",
              output: join(dir, `${String(i).padStart(2, "0")}.jpg`),
            });
          }
        } finally {
          await browser.close({ silent: true });
        }
      },
    ),
  );
};
