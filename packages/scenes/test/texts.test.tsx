// @vitest-environment jsdom
import { safeZoneFor, type Storyboard } from "@media/schema";
import { Thumbnail } from "@remotion/player";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  DEFAULT_BRAND_KIT,
  readTextsLine,
  ReportedVideo,
  shownTexts,
  textsLine,
} from "../src/index.js";

// V12-47: the film says which texts it shows. jsdom lays nothing out, so each
// element carries its own box: data-box="left top width height".

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

function boxOf(element: Element | null): DOMRect {
  const [x = 0, y = 0, width = 1080, height = 1920] = (
    element?.closest("[data-box]")?.getAttribute("data-box") ?? ""
  )
    .split(" ")
    .filter(Boolean)
    .map(Number);
  return {
    x,
    y,
    width,
    height,
    left: x,
    top: y,
    right: x + width,
    bottom: y + height,
  } as DOMRect;
}
/** What the layout says when it cannot be read. */
let broken = false;
beforeEach(() => {
  broken = false;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      return boxOf(this);
    },
  );
  Range.prototype.getBoundingClientRect = function () {
    if (broken) throw new Error("no layout");
    return boxOf(this.startContainer.parentElement);
  };
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return Number(this.dataset.own ?? boxOf(this).width);
    },
  );
});
let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const SCREEN = { left: 0, top: 0, right: 1080, bottom: 1920 };
function read(html: string) {
  document.body.innerHTML = `<main>${html}</main>`;
  return shownTexts(document.querySelector("main")!, SCREEN);
}

describe("the texts on screen", () => {
  test("where each one is, how large, and in which colour", () => {
    expect(
      read(
        '<p data-box="100 500 400 80" style="font-size: 60px; color: rgb(10, 20, 30)">  Half a\n mile </p>',
      ),
    ).toEqual([
      {
        text: "Half a mile",
        x: 100,
        y: 500,
        width: 400,
        height: 80,
        size: 60,
        whole: 1,
        opacity: 1,
        ink: [10, 20, 30],
        role: "scene",
      },
    ]);
  });

  test("its scene's own scale counts", () => {
    // Laid out 800 wide, drawn 400 wide.
    const [half] = read(
      '<p data-box="0 0 400 40" data-own="800" style="font-size: 60px"><b data-box="0 0 30 40">So</b></p>',
    );
    expect(half!.size).toBe(30);
    const [alone] = read(
      '<i data-box="0 0 30 40" style="font-size: 50px">a</i>',
    );
    expect(alone!.size).toBe(50);
  });

  test("a parent that fades or cuts it", () => {
    const [seen] = read(
      '<div style="opacity: 0.5"><div data-box="0 0 300 100" style="overflow: hidden"><p data-box="0 60 300 80" style="opacity: 0.5">Cut off</p></div></div>',
    );
    expect([seen!.opacity, seen!.whole]).toEqual([0.25, 0.5]);
    // Half outside the film.
    const [out] = read('<p data-box="-200 0 400 80">Leaving</p>');
    expect(out!.whole).toBe(0.5);
  });

  test("captions and fine print are told from what the scene says", () => {
    expect(
      read(
        "<div data-caption-zone><span>said</span></div><div data-source>Photo: NASA</div><span data-fine-print>nasa.gov</span><p>Shown</p>",
      ).map((t) => [t.text, t.role]),
    ).toEqual([
      ["said", "caption"],
      ["Photo: NASA", "fine"],
      ["nasa.gov", "fine"],
      ["Shown", "scene"],
    ]);
  });

  test("what nobody can see or read is left out", () => {
    expect(
      read(
        '<p style="visibility: hidden">a</p><p data-box="0 0 0 0">b</p><p style="color: rgba(0, 0, 0, 0)">c</p><p>· → ·</p>',
      ),
    ).toEqual([]);
  });

  test("the words of a drawing", () => {
    document.body.innerHTML =
      '<main><svg style="overflow: hidden"><g style="overflow: hidden"><text data-box="10 10 90 30" style="fill: rgb(1, 2, 3); font-size: 20px">P</text></g><text style="fill: url(#shade)">Q</text><text style="fill: none">R</text></svg></main>';
    const matrix = { a: 0, b: 3 } as DOMMatrix;
    for (const [i, text] of [...document.querySelectorAll("text")].entries())
      Object.defineProperty(text, "getScreenCTM", {
        value: () => (i === 0 ? matrix : null),
      });
    const found = shownTexts(document.querySelector("main")!, SCREEN);
    expect(found.map((t) => [t.text, t.size > 0, t.ink])).toEqual([
      ["P", true, [1, 2, 3]],
      ["Q", expect.any(Boolean), null],
    ]);
  });

  test("a sample goes through the browser's console", () => {
    const sample = { frame: 5, texts: [] };
    expect(readTextsLine(textsLine(sample))).toEqual(sample);
    expect(readTextsLine("Download the React DevTools")).toBeUndefined();
  });
});

const storyboard: Storyboard = {
  schemaVersion: 1,
  channelId: "6f1c1b7e-0000-4000-8000-0000000000c1",
  language: "en",
  width: 1080,
  height: 1920,
  fps: 30,
  audio: { assetId: "6f1c1b7e-0000-4000-8000-0000000000a1", durationMs: 4000 },
  captions: {
    style: "pop",
    words: [{ text: "Three", startMs: 0, endMs: 900, highlight: false }],
  },
  scenes: [
    {
      id: "s1",
      scene: "title-card@1",
      startMs: 0,
      endMs: 4000,
      props: { title: "Git aliases", subtitle: null },
    },
  ],
};

describe("the film that reports", () => {
  async function play(frame: number, reportTexts?: boolean) {
    const said = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <Thumbnail
          component={ReportedVideo}
          compositionWidth={1080}
          compositionHeight={1920}
          durationInFrames={120}
          fps={30}
          frameToDisplay={frame}
          inputProps={{
            storyboard,
            brandKit: DEFAULT_BRAND_KIT,
            audioSrc: null,
            zone: safeZoneFor([]),
            ...(reportTexts !== undefined && { reportTexts }),
          }}
        />,
      );
    });
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(container.textContent).toContain("Git aliases");
    return said.mock.calls.flatMap(([line]) => {
      const sample = readTextsLine(String(line));
      return sample ? [sample] : [];
    });
  }

  test("says what is on every fifth frame, when it is asked to", async () => {
    const [sample, ...more] = await play(20, true);
    expect(more).toEqual([]);
    expect(sample!.frame).toBe(20);
    expect(sample!.texts.map((t) => t.text)).toContain("Git aliases");
  });
  test("says nothing on the other frames, nor when nobody asks", async () => {
    expect(await play(21, true)).toEqual([]);
    expect(await play(20)).toEqual([]);
  });
  test("one that cannot be read never stops the film", async () => {
    const warned = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    broken = true;
    expect(await play(20, true)).toEqual([]);
    expect(warned).toHaveBeenCalledWith(
      "the texts on screen could not be read",
      expect.any(Error),
    );
  });
});
