// @vitest-environment jsdom
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { PassThrough } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  chromeArgs,
  overPipe,
  withChrome,
  type WithPage,
} from "../src/visuals/browser.js";
import {
  clearTheWay,
  findWords,
  stillLoading,
} from "../src/visuals/in-page.js";
import { onPicture, photographer, SCREEN } from "../src/visuals/page.js";

// V12-22: a source page as a picture, with the place of the quoted words.

const ALWAYS = new AbortController().signal;

describe("inside the page", () => {
  /** jsdom draws nothing: each letter is 10 wide on a line of 20, hidden text has no place. */
  beforeEach(() => {
    vi.stubGlobal("scrollTo", vi.fn());
    const hidden = (node: Node) =>
      !!(node.parentElement ?? (node as Element)).closest("[data-hidden]");
    Range.prototype.getClientRects = function () {
      if (hidden(this.startContainer)) return [] as unknown as DOMRectList;
      const wide = Math.max(1, this.toString().length) * 10;
      const rects = [new DOMRectLike(0, 40, wide, 20)];
      if (this.startContainer !== this.endContainer)
        rects.push(
          new DOMRectLike(wide, 42, 10, 16),
          new DOMRectLike(0, 60, 50, 20),
        );
      return rects as unknown as DOMRectList;
    };
    Range.prototype.getBoundingClientRect = () =>
      new DOMRectLike(0, 40, 10, 20) as DOMRect;
  });
  class DOMRectLike {
    constructor(
      readonly x: number,
      readonly y: number,
      readonly width: number,
      readonly height: number,
    ) {}
    get top() {
      return this.y;
    }
  }
  afterEach(() => vi.unstubAllGlobals());

  test("finds words across tags, whatever their spaces, quotes and footnotes", () => {
    document.body.innerHTML = `<p>A tank with <b>2.3</b><i>&nbsp;</i>million gallons<sup>[4]</sup> \u201cburst\u201d</p>`;
    expect(findWords("2.3 million")).toHaveLength(2);
    expect(findWords('gallons "burst"')).not.toBeNull();
    expect(scrollTo).toHaveBeenCalledWith(
      expect.objectContaining({ behavior: "instant" }),
    );
  });

  test("words nobody can see do not count", () => {
    document.body.innerHTML = `<p data-hidden>secret words</p><script>secret words</script><p style="visibility:hidden">secret words</p>`;
    expect(findWords("secret words")).toBeNull();
    expect(findWords("  ")).toBeNull();
    document.body.innerHTML += "<p>secret words</p>";
    expect(findWords("Secret words")).toEqual([
      { x: 0, y: 40, width: 120, height: 20 },
    ]);
  });

  test("a picture that did not load goes away, one on its way stays (V12-36)", () => {
    document.body.innerHTML = '<img id="broken"><img id="late"><img id="fine">';
    const state = (id: string, complete: boolean, naturalWidth: number) => {
      const image = document.getElementById(id)!;
      Object.defineProperties(image, {
        complete: { value: complete },
        naturalWidth: { value: naturalWidth },
        currentSrc: { value: "https://example.com/a.png" },
      });
      return image;
    };
    const images = [
      state("broken", true, 0),
      state("late", false, 0),
      state("fine", true, 640),
    ];
    clearTheWay();
    expect(images.map((i) => i.style.display)).toEqual(["none", "", ""]);
  });

  test("a picture with an empty address goes away, a place without one stays (V12-77)", () => {
    document.body.innerHTML = '<img id="empty" src=""><img id="place">';
    for (const image of document.querySelectorAll("img"))
      Object.defineProperties(image, {
        complete: { value: true },
        naturalWidth: { value: 0 },
        currentSrc: { value: "" },
      });
    clearTheWay();
    expect(
      [...document.querySelectorAll("img")].map((i) => i.style.display),
    ).toEqual(["none", ""]);
  });

  test("only the pictures on the screen are waited for (V12-77)", () => {
    document.body.innerHTML = "<img><img><img>";
    const put = (i: number, top: number, complete: boolean) => {
      const image = document.querySelectorAll("img")[i]!;
      Object.defineProperty(image, "complete", { value: complete });
      image.getBoundingClientRect = () => new DOMRect(0, top, 100, 100);
    };
    put(0, 10, true);
    put(1, 10, false);
    put(2, innerHeight + 10, false);
    expect(stillLoading()).toBe(1);
  });

  test("a cookie box and a wall go away, the header stays", () => {
    document.body.innerHTML = `
      <header style="position:sticky">The Paper</header>
      <div id="ask" style="position:fixed">We would like to send you notifications</div>
      <div id="wall" style="position:fixed">Hello</div>
      <dialog open>Join</dialog><p>The story</p>`;
    document.body.style.overflow = "hidden";
    const size = (width: number, height: number) => () =>
      new DOMRectLike(0, 0, width, height) as DOMRect;
    document.getElementById("wall")!.getBoundingClientRect = size(1024, 768);
    const text = clearTheWay();
    const shown = (selector: string) =>
      document.querySelector<HTMLElement>(selector)!.style.display !== "none";
    expect(["header", "#ask", "#wall", "dialog"].map(shown)).toEqual([
      true,
      false,
      false,
      false,
    ]);
    expect(document.body.style.overflow).toBe("visible");
    expect(text).toContain("The story");
  });
});

test("the lines on the screen are parts of the picture", () => {
  expect(
    onPicture([
      { x: 43, y: 86, width: 215, height: 43 },
      { x: 0, y: SCREEN.height, width: 10, height: 10 },
      { x: 387, y: 0, width: 100, height: 86 },
    ]),
  ).toEqual([
    { x: 0.1, y: 0.1, width: 0.5, height: 0.05 },
    { x: 0.9, y: 0, width: expect.closeTo(0.1, 5), height: 0.1 },
  ]);
});

describe("a visit", () => {
  let cwd: string;
  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "visuals-page-"));
  });
  afterEach(() => rm(cwd, { recursive: true, force: true }));

  /** A browser that answers `status`, shows `text` and finds the quote at `lines`. */
  const browser = ({
    status = 200,
    text = "A real page. ".repeat(20),
    lines = null as unknown,
    errorText = undefined as string | undefined,
    /** How many pictures are on their way, look after look. */
    loading = [] as number[],
  } = {}) => {
    const sent: [string, object | undefined][] = [];
    const withPage: WithPage = async ({ proxy }, use) => {
      sent.push(["proxy", { proxy }]);
      const told = new Map<string, (p: Record<string, unknown>) => void>();
      return use({
        on: (method, listener) => void told.set(method, listener),
        send: async (method, params) => {
          sent.push([method, params]);
          if (method === "Page.navigate" && !errorText) {
            const event = told.get("Network.responseReceived")!;
            event({ type: "Script", response: { status: 500 } });
            event({ type: "Document", response: { status } });
            event({ type: "Document", response: { status: 404 } });
            told.get("Page.loadEventFired")!({});
          }
          if (method === "Page.navigate") return { errorText };
          if (method === "Browser.getVersion") return { userAgent: "Chrome" };
          if (method === "Page.captureScreenshot")
            return { data: Buffer.from("a picture").toString("base64") };
          if (method === "Runtime.evaluate") {
            const { expression } = params as { expression: string };
            if (expression.includes("function stillLoading"))
              return { result: { value: loading.shift() ?? 0 } };
            return {
              result: {
                value: expression.includes("createTreeWalker") ? lines : text,
              },
            };
          }
          return {};
        },
      });
    };
    return { sent, withPage };
  };
  const take = (withPage: WithPage, quote: string | null = null) =>
    photographer(withPage)({
      url: "https://a.test/story",
      quote,
      cwd,
      name: "visual-0",
      signal: ALWAYS,
    });

  test("pictures the page at the quoted words, as a phone, through the guarded proxy", async () => {
    const { sent, withPage } = browser({
      lines: [{ x: 43, y: 86, width: 215, height: 43 }],
    });
    const picture = await take(withPage, "the words");
    expect(picture).toMatchObject({ width: 1290, height: 2580 });
    expect(picture.highlights).toEqual([
      { x: 0.1, y: 0.1, width: 0.5, height: 0.05 },
    ]);
    expect(await readFile(picture.path, "utf8")).toBe("a picture");
    expect(sent[0]).toEqual([
      "proxy",
      { proxy: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/) },
    ]);
    const agent = sent.find(([m]) => m === "Emulation.setUserAgentOverride");
    expect(JSON.stringify(agent)).toContain("SM-Forge/media");
  }, 15_000);

  test("waits for the pictures on the screen, then clears the way once more (V12-77)", async () => {
    const { sent, withPage } = browser({ loading: [2, 1] });
    await take(withPage);
    const asked = sent
      .filter(([m]) => m === "Runtime.evaluate")
      .map(
        ([, p]) =>
          /function (\w+)/.exec((p as { expression: string }).expression)?.[1],
      );
    expect(asked).toEqual([
      "clearTheWay",
      "stillLoading",
      "stillLoading",
      "stillLoading",
      "clearTheWay",
    ]);
    expect(sent.at(-1)![0]).toBe("Page.captureScreenshot");
  }, 15_000);

  test("without the words, the top of the page, with nothing to point at", async () => {
    expect((await take(browser().withPage, "gone")).highlights).toEqual([]);
  }, 15_000);

  test.each([
    [{ status: 403 }, "refused it (403)"],
    [{ status: 404 }, "does not exist"],
    [{ errorText: "net::ERR" }, "did not open"],
    [{ text: "Hi" }, "does not show its page"],
    [
      { text: `${"Please wait. ".repeat(9)} Verify you are human` },
      "does not show its page",
    ],
  ])(
    "%j is a reason",
    async (page, why) => {
      await expect(take(browser(page).withPage)).rejects.toThrow(why);
    },
    15_000,
  );
});

describe("the browser", () => {
  test("starts empty, with the proxy as its only way out", () => {
    const args = chromeArgs("/job/browser", "http://127.0.0.1:9");
    expect(args).toContain("--user-data-dir=/job/browser");
    expect(args).toContain("--proxy-server=http://127.0.0.1:9");
    expect(args).toContain("--proxy-bypass-list=<-loopback>");
    expect(args.join(" ")).not.toContain("no-sandbox");
  });

  test("messages over a pipe: answers, refusals, events, and the end", async () => {
    const [input, output] = [new PassThrough(), new PassThrough()];
    const chrome = overPipe(input, output);
    const events: unknown[] = [];
    chrome.on("Page.loaded", (p) => events.push(p));
    const [one, two, three] = [
      chrome.send("A"),
      chrome.send("B"),
      chrome.send("C"),
    ];
    const refused = expect(two).rejects.toThrow("no");
    const cut = expect(three).rejects.toThrow("closed");
    output.write('{"id":1,"result":{"a":1}}\0{"method":"Page.lo');
    output.write('aded","params":{"b":2}}\0{"method":"Other"}\0');
    output.write('{"id":2,"error":{"message":"no"}}\0{"id":9}\0');
    expect(await one).toEqual({ a: 1 });
    await refused;
    expect(events).toEqual([{ b: 2 }]);
    output.destroy();
    await cut;
    expect(String(input.read())).toContain('{"id":1,"method":"A"');
  });

  test("one that cannot start is an error, not a wait", async () => {
    await expect(
      withChrome(async () => "/nowhere/chrome")(
        { cwd: tmpdir(), proxy: "http://127.0.0.1:9", signal: ALWAYS },
        async () => "never",
      ),
    ).rejects.toThrow();
  });
});
