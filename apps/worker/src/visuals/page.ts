import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { PictureBox } from "@media/schema";
import { USER_AGENT } from "../trends/http.js";
import type { BrowserPage, WithPage } from "./browser.js";
import { clearTheWay, findWords, stillLoading, type Box } from "./in-page.js";
import { VisualProblem } from "./problem.js";
import { guardedProxy } from "./proxy.js";
import { webAddress } from "./web.js";

/** A phone's screen, drawn sharp enough to zoom into: 1290 × 2580 pixels. */
export const SCREEN = { width: 430, height: 860, scale: 3 } as const;
const PAGE_TIMEOUT_MS = 45_000;
/** A page that never ends loading is pictured as it stands. */
const LOAD_MS = 15_000;
const SETTLE_MS = 1_500;
/** Pictures that are asked for late get this long; one that takes longer stays as it is. */
const PICTURES_MS = 4_000;
const LOOK_AGAIN_MS = 250;

export interface PagePicture {
  path: string;
  width: number;
  height: number;
  /** Where the quoted words stand; none when the page does not show them. */
  highlights: PictureBox[];
}

export interface PageRequest {
  url: string;
  quote: string | null;
  /** The job's folder and the picture's name in it. */
  cwd: string;
  name: string;
  signal: AbortSignal;
}
export type Photograph = (request: PageRequest) => Promise<PagePicture>;

/** What a site shows instead of its page when it doubts a visitor. We do not try to pass. */
const DOUBTS =
  /verify (that )?you are (a )?human|just a moment|are you a robot|unusual traffic|enable javascript|access denied|captcha/i;
const FEW_WORDS = 1_500;

const call = async <T>(
  page: BrowserPage,
  code: (...args: never[]) => T,
  ...args: unknown[]
): Promise<T> => {
  const { result, exceptionDetails } = await page.send("Runtime.evaluate", {
    expression: `(${code.toString()})(${args.map((a) => JSON.stringify(a)).join(",")})`,
    returnByValue: true,
  });
  if (exceptionDetails) throw new Error("the page broke the search in it");
  return (result as { value: T }).value;
};

const clamp = (n: number) => Math.min(1, Math.max(0, n));
/** The lines on the screen, as parts of the picture. */
export function onPicture(lines: readonly Box[]): PictureBox[] {
  return lines
    .filter((l) => l.y >= 0 && l.y + l.height <= SCREEN.height)
    .slice(0, 12)
    .map((l) => {
      const x = clamp(l.x / SCREEN.width);
      const y = clamp(l.y / SCREEN.height);
      return {
        x,
        y,
        width: Math.min(1 - x, clamp(l.width / SCREEN.width)),
        height: Math.min(1 - y, clamp(l.height / SCREEN.height)),
      };
    });
}

async function visit(
  page: BrowserPage,
  url: URL,
  { quote, cwd, name }: PageRequest,
): Promise<PagePicture> {
  let status = 0;
  page.on("Network.responseReceived", ({ type, response }) => {
    // The page itself comes first; its frames are documents too.
    if (type === "Document" && status === 0)
      status = (response as { status: number }).status;
  });
  const loaded = new Promise<void>((done) =>
    page.on("Page.loadEventFired", () => done()),
  );
  await page.send("Network.enable");
  await page.send("Page.enable");
  const { userAgent } = await page.send("Browser.getVersion");
  await page.send("Emulation.setUserAgentOverride", {
    // It says who we are, and "Mobile" asks for the page made for phones.
    userAgent: `${String(userAgent)} Mobile ${USER_AGENT}`,
  });
  await page.send("Emulation.setDeviceMetricsOverride", {
    width: SCREEN.width,
    height: SCREEN.height,
    deviceScaleFactor: SCREEN.scale,
    mobile: true,
  });
  const { errorText } = await page.send("Page.navigate", { url: url.href });
  if (errorText) throw new VisualProblem("the page did not open");
  await Promise.race([loaded, sleep(LOAD_MS, undefined, { ref: false })]);
  await sleep(SETTLE_MS);
  if (status >= 400)
    throw new VisualProblem(
      status === 404 || status === 410
        ? "the page does not exist"
        : `the site refused it (${status})`,
    );
  const text = await call(page, clearTheWay);
  if (text.length < 80 || (text.length < FEW_WORDS && DOUBTS.test(text)))
    throw new VisualProblem("the site does not show its page to the studio");
  const words = quote?.trim() ? quote : null;
  let lines = words ? await call(page, findWords, words) : null;
  // Pictures that load on the way may move the words, and one that fails
  // leaves its broken box: look at the page again once they are through.
  if (lines) await sleep(SETTLE_MS);
  const until = Date.now() + PICTURES_MS;
  while ((await call(page, stillLoading)) > 0 && Date.now() < until)
    await sleep(LOOK_AGAIN_MS);
  await call(page, clearTheWay);
  if (lines) lines = await call(page, findWords, words);
  const { data } = await page.send("Page.captureScreenshot", {
    format: "jpeg",
    quality: 90,
  });
  const path = join(cwd, `${name}.jpg`);
  await writeFile(path, Buffer.from(String(data), "base64"));
  return {
    path,
    width: SCREEN.width * SCREEN.scale,
    height: SCREEN.height * SCREEN.scale,
    highlights: onPicture(lines ?? []),
  };
}

/**
 * A picture of a public page as a phone shows it, at the quoted words when
 * the page has them (FR-RS-2). A fresh, empty browser for each page, whose
 * only way out is the guarded proxy.
 */
export function photographer(
  withPage: WithPage,
  proxy = guardedProxy,
): Photograph {
  return async (request) => {
    const url = webAddress(request.url);
    const signal = AbortSignal.any([
      request.signal,
      AbortSignal.timeout(PAGE_TIMEOUT_MS),
    ]);
    const way = await proxy();
    const profile = await mkdtemp(join(request.cwd, "browser-"));
    try {
      return await withPage(
        { cwd: profile, proxy: way.address, signal },
        (page) => visit(page, url, request),
      );
    } finally {
      await way.close();
      await rm(profile, { recursive: true, force: true, maxRetries: 3 });
    }
  };
}
