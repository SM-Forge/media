// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  Channel,
  Platform,
  Posts,
  Step,
  VideoDetail,
} from "@media/schema";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  OverFilmControl,
  OverFilmLayer,
  postLine,
  useOverFilm,
} from "../../src/web/platform-ui.js";

// V12-96 (FR-RD-3, TRD §8): what a platform's app lays over a video.

const FILE = "6f1c1b7e-0000-4000-8000-0000000000a1";
const NONE: Posts = { instagram: null, tiktok: null, youtube_shorts: null };
const pack = (version: number, posts: Partial<Posts>) =>
  ({
    kind: "publish_pack",
    version,
    output: {
      coverTitle: "Stop typing git twice",
      posts: { ...NONE, ...posts },
      hashtags: ["#git", "#cli", "#dev"],
      ctaKeyword: null,
      coverAssetId: FILE,
      zipAssetId: FILE,
    },
  }) as unknown as Step;
const videoWith = (...steps: Step[]) => ({ steps }) as unknown as VideoDetail;

const zone = { top: 260, bottom: 420, left: 90, right: 150 };
let root: Root;
let taps: number;
function Film({
  platforms,
  video,
}: Pick<Channel, "platforms"> & {
  video: VideoDetail;
}) {
  const over = useOverFilm(platforms);
  return (
    <>
      <div className="screen">
        <button type="button" onClick={() => (taps += 1)} />
        <OverFilmLayer
          shown={over.shown}
          zone={zone}
          account="Terminal Tips"
          video={video}
        />
      </div>
      <OverFilmControl over={over} />
    </>
  );
}
const open = async (platforms: Platform[], video = videoWith()) => {
  await act(async () => root?.unmount());
  document.body.innerHTML = "<main></main>";
  root = createRoot(document.querySelector("main")!);
  await act(async () =>
    root.render(<Film platforms={platforms} video={video} />),
  );
};
const list = () => document.querySelector("select")!;
const options = () => [...list().options].map((o) => o.textContent);
const choose = (value: string) =>
  act(async () => {
    list().value = value;
    list().dispatchEvent(new Event("change", { bubbles: true }));
  });
const shown = () => document.querySelector<HTMLElement>("[data-platform]");

beforeEach(() => {
  taps = 0;
  localStorage.clear();
});
afterEach(() => act(async () => root.unmount()));

test("only the channel's platforms are offered, and the choice is kept", async () => {
  await open(["instagram", "tiktok", "youtube_shorts"]);
  expect(options()).toEqual(["Off", "Instagram", "YouTube Shorts"]);
  expect(shown()).toBeNull();
  await choose("youtube_shorts");
  expect(shown()!.dataset.platform).toBe("youtube_shorts");
  // A channel without it shows nothing, and forgets nothing.
  await open(["instagram"]);
  expect(options()).toEqual(["Off", "Instagram"]);
  expect(shown()).toBeNull();
  await open(["youtube_shorts"]);
  expect(shown()!.dataset.platform).toBe("youtube_shorts");
  await choose("off");
  await open(["youtube_shorts"]);
  expect(shown()).toBeNull();
});

test.each([[["tiktok"]], [[]]] as Platform[][][])(
  "a channel with %j keeps the plain frame",
  async (platforms) => {
    await open(platforms);
    expect(document.querySelector("select")).toBeNull();
    const button = () =>
      document.querySelector<HTMLElement>('[aria-label="Safe zones"]')!;
    await act(async () => button().click());
    expect(document.body.textContent).toContain("Safe on every platform");
    await open(platforms);
    expect(button().getAttribute("aria-pressed")).toBe("true");
    await act(async () => button().click());
    expect(document.querySelector(".over-film")).toBeNull();
  },
);

test("the account is the channel; the text is the video's own once it has one", async () => {
  await open(["instagram", "youtube_shorts"]);
  await choose("instagram");
  expect(shown()!.textContent).toBe("Terminal TipsFollow");
  const video = videoWith(
    pack(2, {
      instagram: { caption: "Three aliases.\nThe second line." },
      youtube_shorts: { title: "Git, faster", description: "Aliases." },
    }),
    pack(1, { instagram: { caption: "The old text" } }),
  );
  await open(["instagram", "youtube_shorts"], video);
  expect(shown()!.querySelector("p")!.textContent).toBe("Three aliases.");
  await choose("youtube_shorts");
  expect(shown()!.querySelector("p")!.textContent).toBe("Git, faster");
  expect(postLine(video, "tiktok")).toBeUndefined();
  expect(postLine(video, "facebook")).toBeUndefined();
  const there = videoWith(pack(1, { facebook: { text: "A note.\nMore" } }));
  expect(postLine(there, "facebook")).toBe("A note.");
});

test("it takes no taps, has nothing to focus and is not read aloud", async () => {
  const css = readFileSync(join(__dirname, "../../src/web/styles.css"), "utf8");
  await open(["instagram"]);
  await choose("instagram");
  expect(shown()!.getAttribute("aria-hidden")).toBe("true");
  expect(
    shown()!.querySelectorAll("button, a, input, [tabindex]"),
  ).toHaveLength(0);
  // jsdom has no hit test: the one rule of the layer says it, and none takes it back.
  expect(/^\.over-film \{[^}]*pointer-events: none;/m.test(css)).toBe(true);
  expect(css).not.toMatch(/\.platform-ui[^{]*\{[^}]*pointer-events/);
  await act(async () =>
    document.querySelector<HTMLElement>(".screen button")!.click(),
  );
  expect(taps).toBe(1);
});
