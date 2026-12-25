import { join } from "node:path";
import {
  ensureBrowser,
  makeCancelSignal,
  openBrowser,
  renderMedia,
  renderStill,
  selectComposition,
} from "@remotion/renderer";
import {
  STORYBOARD_COMPOSITION_ID,
  type StoryboardVideoProps,
} from "@media/scenes";
import { renderBundleDir } from "@media/scenes/node";
import type { WorkerRuntime } from "./config.js";

export interface RenderRequest {
  inputProps: StoryboardVideoProps;
  /** Absolute path of the MP4 to write. */
  output: string;
  runtime: WorkerRuntime;
  /** Aborted: the render stops (FR-PL-10). */
  signal?: AbortSignal | undefined;
  /** How much of the video is rendered, as Remotion measures it. */
  onPercent?: ((percent: number) => void) | undefined;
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
 * The final render (TRD §7, §8; T4): the prebuilt bundle's Storyboard
 * composition, H.264 yuv420p BT.709, AAC; concurrency 5 on `macos-gpu`,
 * Remotion's default on `linux-cpu`.
 */
export const remotionRender: Render = async ({
  inputProps,
  output,
  runtime,
  signal,
  onPercent,
}) => {
  const serveUrl = renderBundleDir();
  const chromeMode = chromeModeFor(process.platform);
  const composition = await selectComposition({
    serveUrl,
    id: STORYBOARD_COMPOSITION_ID,
    inputProps,
    chromeMode,
    timeoutInMilliseconds: FRAME_TIMEOUT_MS,
  });
  signal?.throwIfAborted();
  const { cancelSignal, cancel } = makeCancelSignal();
  signal?.addEventListener("abort", cancel, { once: true });
  await renderMedia({
    composition,
    serveUrl,
    inputProps,
    chromeMode,
    cancelSignal,
    onProgress: ({ progress }) => onPercent?.(Math.floor(progress * 100)),
    codec: "h264",
    audioCodec: "aac",
    pixelFormat: "yuv420p",
    colorSpace: "bt709",
    crf: 18,
    x264Preset: "medium",
    outputLocation: output,
    timeoutInMilliseconds: FRAME_TIMEOUT_MS,
    ...(runtime === "macos-gpu" ? { concurrency: 5 } : {}),
  });
};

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

/** Pages that draw stills at the same time: the Mac may be rendering too. */
const STILL_PAGES = 3;

/** Several moments of one composition, small, with one browser (V12-27). */
export const remotionStills: Stills = async ({
  inputProps,
  frames,
  scale,
  dir,
  signal,
}) => {
  const serveUrl = renderBundleDir();
  const chromeMode = chromeModeFor(process.platform);
  const browser = await openBrowser("chrome", { chromeMode });
  try {
    const shared = {
      serveUrl,
      inputProps,
      chromeMode,
      puppeteerInstance: browser,
      timeoutInMilliseconds: FRAME_TIMEOUT_MS,
    };
    const composition = await selectComposition({
      ...shared,
      id: STORYBOARD_COMPOSITION_ID,
    });
    const waiting = [...frames.entries()];
    await Promise.all(
      Array.from({ length: STILL_PAGES }, async () => {
        for (let next = waiting.shift(); next; next = waiting.shift()) {
          signal?.throwIfAborted();
          const [i, frame] = next;
          await renderStill({
            ...shared,
            composition,
            frame,
            scale,
            imageFormat: "jpeg",
            output: join(dir, `${String(i).padStart(2, "0")}.jpg`),
          });
        }
      }),
    );
  } finally {
    await browser.close({ silent: true });
  }
};
