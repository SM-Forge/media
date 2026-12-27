import { rm } from "node:fs/promises";
import { availableParallelism, loadavg } from "node:os";
import { dirname, join } from "node:path";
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
  storyboardMetadata,
  STORYBOARD_COMPOSITION_ID,
  THUMBNAIL_COMPOSITION_ID,
  THUMBNAIL_PLAYER,
  type StoryboardVideoProps,
  type TextSample,
  type ThumbnailImageProps,
} from "@media/scenes";
import { renderBundleDir } from "@media/scenes/node";
import {
  localPictures,
  sceneParts,
  encoder,
  type ScenePart,
} from "./render-scenes.js";
import { inLine } from "./in-line.js";
import { restoreFrameClock } from "./render-clock.js";
import { openStore, type PartStore } from "./render-store.js";
import {
  PartWatch,
  stopwatch,
  type PartTimes,
  type RenderTimes,
} from "./render-times.js";

export interface RenderRequest {
  inputProps: StoryboardVideoProps;
  /** A private folder outside the job; omit for a whole-film render. */
  cacheDir?: string;
  /** A silent film drawn ahead is useful only if it can be kept. */
  ahead?: boolean;
  /**
   * V12-59: true draws every part again, false only the missing ones, none
   * when all are kept. Absent: the missing ones, or all when none is.
   */
  redraw?: boolean | undefined;
  download?: (url: string) => Promise<Uint8Array>;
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
/** Pending cache writes refer to files in the job directory. */
export interface RenderedParts {
  keep(): Promise<void>;
  drop(): Promise<void>;
}
export type Render = (request: RenderRequest) => Promise<RenderedParts | void>;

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

/** Silent parts, joined without encoding them again (FR-RD-2). */
export const remotionRender: Render = async (request) => {
  const { inputProps: video, output, cacheDir, download, signal } = request;
  const opening = stopwatch();
  const bundle = renderBundleDir();
  const whole = () =>
    request.ahead ? undefined : draw(request, bundle, opening);
  if (!cacheDir || video.presenter || !download) return whole();

  const store = await openStore(cacheDir);
  if (!store) return whole();
  const local = await localPictures(
    dirname(output),
    bundle,
    video,
    download,
    signal,
  ).catch(() => undefined);
  if (!local) {
    signal?.throwIfAborted();
    return whole();
  }
  try {
    signal?.throwIfAborted();
    const parts = sceneParts(local.video, local.build);
    // x264 needs room for its reordered frames. Published shots last at
    // least a second. Never concatenate one- or two-frame fragments.
    if (parts.some(({ frames: [a, b] }) => b - a + 1 < video.storyboard.fps))
      return await whole();
    return await draw(
      { ...request, inputProps: local.video },
      local.serveUrl,
      opening,
      { parts, store },
    );
  } finally {
    await local.clean();
  }
};

interface Reuse {
  parts: ScenePart[];
  store: PartStore;
}

async function draw(
  {
    inputProps: video,
    output,
    redraw,
    signal,
    onPercent,
    onTimes,
    onTexts,
  }: RenderRequest,
  serveUrl: string,
  opening: () => number,
  reuse?: Reuse,
) {
  const inputProps = { ...video, reportTexts: !!reuse || !!onTexts };
  const load = Number(loadavg()[0]!.toFixed(1));
  const chromeMode = chromeModeFor(process.platform);
  // No browser solely to ask the root about dimensions we already have,
  // and no browser at all if every part was kept.
  const composition = reuse
    ? {
        ...storyboardMetadata(video.storyboard),
        id: STORYBOARD_COMPOSITION_ID,
        props: inputProps,
        defaultProps: {},
        defaultCodec: null,
        defaultOutName: null,
        defaultVideoImageFormat: null,
        defaultPixelFormat: null,
        defaultProResProfile: null,
        defaultSampleRate: null,
      }
    : await selectComposition({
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
  const browsers = browsersFor(availableParallelism());
  const ranges = reuse
    ? reuse.parts.map((p) => p.frames)
    : filmParts(durationInFrames, browsers).ranges;
  const joined = reuse ? `${output}.joined.mp4` : output;
  const files = ranges.map((_, i) => `${output}.part${i}.ts`);
  const drawn = ranges.map(() => 0);
  const samples = ranges.map(() => new Map<number, TextSample>());
  const watches: PartWatch[] = [];
  const times: PartTimes[] = [];
  let join: number | null = null;
  const length = (i: number) => ranges[i]![1] - ranges[i]![0] + 1;
  function progress(i: number, value: number) {
    drawn[i] = value * length(i);
    const done = drawn.reduce((sum, n) => sum + n, 0);
    onPercent?.(Math.floor((done / durationInFrames) * 100));
  }
  async function render(
    i: number,
    puppeteerInstance?: Awaited<ReturnType<typeof openBrowser>>,
  ) {
    const frameRange = ranges[i]!;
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
        puppeteerInstance,
        concurrency: 1,
        onBrowserLog: ({ text }) => {
          const sample = inputProps.reportTexts && readTextsLine(text);
          if (
            !sample ||
            sample.frame < frameRange[0] ||
            sample.frame > frameRange[1]
          )
            return;
          samples[i]!.set(sample.frame, sample);
          onTexts?.(sample);
        },
        onProgress: ({ progress: value, renderedFrames }) => {
          watch.progress(renderedFrames);
          progress(i, value);
        },
        ...encoder,
        outputLocation: files[i]!,
        timeoutInMilliseconds: FRAME_TIMEOUT_MS,
      });
    } finally {
      times[i] = watch.end();
    }
  }
  let pending: RenderedParts | undefined;
  try {
    const waiting: number[] = [];
    const hits = new Map<number, TextSample[]>();
    for (const i of ranges.keys()) {
      const kept =
        reuse && !redraw
          ? await reuse.store.read(reuse.parts[i]!, files[i]!)
          : undefined;
      signal?.throwIfAborted();
      if (!kept) waiting.push(i);
      else hits.set(i, kept);
    }
    // Nobody said whether to draw a film of which every part is kept.
    if (redraw === undefined && waiting.length === 0) {
      waiting.push(...ranges.keys());
      hits.clear();
    }
    for (const [i, texts] of hits) {
      for (const sample of texts) onTexts?.(sample);
      times[i] = {
        frames: ranges[i]!,
        seconds: 0,
        firstFrame: null,
        drawn: 0,
        kept: true,
      };
      progress(i, 1);
    }
    // Longest first avoids leaving a whole long shot to one browser at the end.
    if (reuse) waiting.sort((a, b) => length(b) - length(a));
    const queue = [...waiting];
    const parts = await Promise.allSettled(
      Array.from({ length: Math.min(browsers, queue.length) }, async () => {
        try {
          if (!reuse) return await render(queue.shift()!);
          let browser: Awaited<ReturnType<typeof openBrowser>> | undefined;
          try {
            for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
              signal?.throwIfAborted();
              if (!browser) {
                browser = await openBrowser("chrome", { chromeMode });
                // Remotion can replace a crashed browser privately while finishing
                // a scene. The replacement is scoped to that call.
                const closed = () => {
                  browser = undefined;
                };
                browser.once("closed", closed);
                browser.once("closed-silent", closed);
              }
              await render(i, browser);
            }
          } finally {
            await browser?.close({ silent: true });
          }
        } catch (error) {
          queue.length = 0;
          cancel();
          throw error;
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
      outputLocation: joined,
      videoFiles: files,
      audioFiles: [],
      codec: "h264",
      fps,
      // This count is used only for audio. TS video is stream-copied.
      framesPerChunk: length(0),
      compositionDurationInFrames: durationInFrames,
      preferLossless: false,
      cancelSignal,
    });
    if (reuse) await restoreFrameClock(joined, output, fps, signal);
    join = joining();
    if (reuse) {
      const { parts, store } = reuse;
      pending = {
        keep: async () => {
          for (const i of waiting) {
            signal?.throwIfAborted();
            await store.keep(
              parts[i]!,
              files[i]!,
              [...samples[i]!.values()].sort((a, b) => a.frame - b.frame),
            );
          }
        },
        drop: () => store.drop(parts),
      };
    }
    return pending;
  } finally {
    onTimes?.({
      load,
      open,
      parts: times.filter(Boolean),
      join,
      gaps: watches.flatMap((w) => w.gaps),
    });
    signal?.removeEventListener("abort", cancel);
    const temporary = pending ? [joined] : reuse ? [...files, joined] : files;
    await Promise.all(temporary.map((file) => rm(file, { force: true })));
  }
}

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

/** Two storyboards at once still open `STILL_BROWSERS`, beside the browsers of a final. */
const stillsInLine = inLine();

/** Several moments of one composition, small (V12-27); one tab per browser, as in the film. */
export const remotionStills: Stills = (request) =>
  stillsInLine(() => drawStills(request));

async function drawStills({
  inputProps,
  frames,
  scale,
  dir,
  signal,
}: StillsRequest): Promise<void> {
  signal?.throwIfAborted();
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
  await inBrowsers([...frames.entries()], signal, ([i, frame], browser) =>
    renderStill({
      ...shared,
      puppeteerInstance: browser,
      composition,
      frame,
      scale,
      imageFormat: "jpeg",
      output: join(dir, `${String(i).padStart(2, "0")}.jpg`),
    }),
  );
}

type Browser = Awaited<ReturnType<typeof openBrowser>>;

/** Shares stills out over a few browsers, each with one tab. */
async function inBrowsers<T>(
  all: readonly T[],
  signal: AbortSignal | undefined,
  still: (item: T, browser: Browser) => Promise<unknown>,
): Promise<void> {
  const waiting = [...all];
  await Promise.all(
    Array.from({ length: Math.min(STILL_BROWSERS, all.length) }, async () => {
      const browser = await openBrowser("chrome", {
        chromeMode: chromeModeFor(process.platform),
      });
      try {
        while (waiting.length > 0) {
          signal?.throwIfAborted();
          await still(waiting.shift()!, browser);
        }
      } finally {
        await browser.close({ silent: true });
      }
    }),
  );
}

export interface ThumbnailRequest {
  props: ThumbnailImageProps;
  /** Absolute path of the file to write, `.png` or `.jpg`. */
  output: string;
  /** The part of the full size; 1 when absent. */
  scale?: number;
}
export type Thumbnails = (
  requests: readonly ThumbnailRequest[],
  signal?: AbortSignal,
) => Promise<void>;

/** Thumbnails, or parts of them, each its own image (V12-100). */
export const remotionThumbnails: Thumbnails = (requests, signal) =>
  stillsInLine(async () => {
    signal?.throwIfAborted();
    const { compositionWidth, compositionHeight, fps, durationInFrames } =
      THUMBNAIL_PLAYER;
    await inBrowsers(
      requests,
      signal,
      ({ props, output, scale = 1 }, puppeteerInstance) =>
        renderStill({
          serveUrl: renderBundleDir(),
          // No browser only to ask the root what is known here.
          composition: {
            id: THUMBNAIL_COMPOSITION_ID,
            width: compositionWidth,
            height: compositionHeight,
            fps,
            durationInFrames,
            props,
            defaultProps: {},
            defaultCodec: null,
            defaultOutName: null,
            defaultVideoImageFormat: null,
            defaultPixelFormat: null,
            defaultProResProfile: null,
            defaultSampleRate: null,
          },
          inputProps: props,
          chromeMode: chromeModeFor(process.platform),
          puppeteerInstance,
          frame: THUMBNAIL_PLAYER.frameToDisplay,
          scale,
          output,
          timeoutInMilliseconds: FRAME_TIMEOUT_MS,
          ...(output.endsWith(".png")
            ? { imageFormat: "png" as const }
            : { imageFormat: "jpeg" as const, jpegQuality: 90 }),
        }),
    );
  });
