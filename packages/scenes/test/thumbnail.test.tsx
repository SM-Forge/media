// @vitest-environment jsdom
import type { ThumbnailIdea, ThumbnailPicture } from "@media/schema";
import { Thumbnail } from "@remotion/player";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test } from "vitest";
import {
  DEFAULT_BRAND_KIT,
  drawnThumbnail,
  THUMBNAIL_LAYOUTS,
  THUMBNAIL_PLAYER,
  THUMBNAIL_SAFE,
  thumbnailCredit,
  ThumbnailImage,
  thumbnailIssues,
  thumbnailLayout,
  thumbnailsAlike,
  type ThumbnailContext,
  type ThumbnailImageProps,
} from "../src/index.js";
import { placed } from "../src/thumbnail/picture.js";
import { arrange } from "../src/thumbnail/type.js";
import {
  drawing,
  frame,
  hills,
  THUMBNAILS,
  thumbnailPlan,
  tiles,
  VISUALS,
} from "./snapshot/thumbnails.js";

// V12-100 (FR-PL-1): the layouts of a thumbnail, drawn in the browser as the
// page draws them, and the rules that code can check.

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const shown: (() => void)[] = [];
afterEach(() => {
  for (const off of shown.splice(0)) act(off);
});
async function draw(props: ThumbnailImageProps): Promise<HTMLElement> {
  const at = document.createElement("div");
  document.body.append(at);
  const root = createRoot(at);
  shown.push(() => {
    root.unmount();
    at.remove();
  });
  await act(async () =>
    root.render(
      <Thumbnail
        component={ThumbnailImage}
        inputProps={props}
        {...THUMBNAIL_PLAYER}
      />,
    ),
  );
  return at;
}

const context: ThumbnailContext = {
  plan: thumbnailPlan("night"),
  visuals: VISUALS,
  brandKit: DEFAULT_BRAND_KIT,
};
const idea = (over: Partial<ThumbnailIdea> = {}): ThumbnailIdea => ({
  idea: "A test",
  why: "A test",
  layout: "full-picture",
  settings: {},
  pictures: [drawing],
  words: ["Gone."],
  credit: null,
  uses: { facts: [], lines: [], scenes: [] },
  ...over,
});
const messages = (over: Partial<ThumbnailIdea>, more = {}) =>
  thumbnailIssues(idea(over), { ...context, ...more }).map((i) => i.message);

const KNOWN = Object.entries(THUMBNAILS).filter(([, p]) =>
  thumbnailLayout(p.design.layout),
);

describe("each layout, with short words and with long ones", () => {
  test.each(Object.entries(THUMBNAILS))("%s is drawn", async (_, props) => {
    const at = await draw(props);
    const said = at.textContent!.replaceAll(/\s+/g, " ").toLowerCase();
    for (const line of props.design.words)
      expect(said).toContain(line.toLowerCase());
    if (props.design.credit)
      expect(at.querySelector("[data-thumbnail-credit]")!.textContent).toBe(
        props.design.credit,
      );
  });

  test.each(KNOWN)("%s breaks no rule and stays in the square", (_, props) => {
    expect(
      thumbnailIssues(props.design, props as unknown as ThumbnailContext),
    ).toEqual([]);
    for (const b of drawnThumbnail(props.design, props.plan, props.brandKit)
      .blocks) {
      expect(b.y).toBeGreaterThanOrEqual(THUMBNAIL_SAFE.top);
      expect(b.y + b.height).toBeLessThanOrEqual(THUMBNAIL_SAFE.bottom);
    }
  });

  test("a layout of a later version is a plain card, not an empty page", async () => {
    const at = await draw(THUMBNAILS["thumbnail-unknown-layout"]!);
    expect(at.querySelector("[data-thumbnail=plain-card]")).not.toBeNull();
    expect(messages({ layout: "of-a-later-version" })).toEqual([
      "there is no layout called of-a-later-version",
    ]);
  });

  test("the worker gets the image without words, and a picture alone", async () => {
    const props = THUMBNAILS["thumbnail-full-picture-long"]!;
    const ground = await draw({ ...props, only: "ground" });
    expect(ground.querySelector("[data-thumbnail-line]")).toBeNull();
    expect(ground.querySelector("[data-thumbnail-credit]")).toBeNull();
    const alone = await draw({
      ...props,
      design: { ...props.design, pictures: [drawing] },
      only: "picture",
    });
    expect(alone.querySelector("[data-drawing]")).not.toBeNull();
  });
});

describe("the words", () => {
  test("break where they get larger, evenly, and keep the breaks they have", () => {
    const at = (text: string) => arrange(text, 920, 440, 280, "serif").lines;
    expect(at("Gone.")).toEqual(["Gone."]);
    expect(at("It began here.")).toEqual(["It began", "here."]);
    expect(at("It\nbegan here.")).toEqual(["It", "began here."]);
  });

  test("too long, too many, too few and not to be read are said, with their line", () => {
    const issues = thumbnailIssues(
      idea({ words: ["Gone.", "one two three four five six seven", "more"] }),
      context,
    );
    expect(issues).toEqual([
      expect.objectContaining({ at: "words", line: 2 }),
      expect.objectContaining({
        line: 1,
        message: expect.stringContaining("33 characters; 24 fit there"),
      }),
    ]);
    expect(
      messages({ layout: "two-halves", pictures: [], words: ["One"] }),
    ).toEqual(["Two halves needs 2 lines; 1 is there"]);
    expect(messages({ words: ["Donaudampfschifffahrtskap"] })).toEqual([
      expect.stringContaining("too long to be read"),
    ]);
  });

  test("a number the video does not say is refused, one it says in words is not", () => {
    const script = {
      sections: [{ kind: "hook", text: "They got twelve of a thousand." }],
    } as never;
    expect(messages({ words: ["12 hit"] }, { script })).toEqual([]);
    expect(messages({ words: ["13 hit"] }, { script })).toEqual([
      "13 is a number the video does not say",
    ]);
    expect(
      messages({ words: ["13 hit"] }, { script, facts: ["13 were hit."] }),
    ).toEqual([]);
  });

  test("a colour like the one under it is said", () => {
    const plain = { ...context.plan };
    delete plain.look;
    const { palette } = DEFAULT_BRAND_KIT;
    const pale = {
      ...DEFAULT_BRAND_KIT,
      palette: { ...palette, fg: "#d8d6d0" },
    };
    expect(
      messages(
        { layout: "plain-card", pictures: [] },
        { plan: plain, brandKit: pale },
      ),
    ).toEqual([expect.stringContaining("does not stand out")]);
  });
});

describe("the pictures", () => {
  const page = { ...VISUALS[0]!, kind: "page" as const };
  const only = (picture: ThumbnailPicture, more = {}) =>
    messages({ pictures: [picture], credit: "Photo: someone" }, more);

  test("only this video's, as many as the layout takes, no page and no logo", () => {
    const from = (visual: string) => ({
      ...hills,
      from: { type: "visual" as const, visual },
    });
    const gone = "a picture is not one of this video's";
    expect(only(from("6f1c1b7e-0000-4000-8000-0000000000ff"))).toEqual([gone]);
    expect(
      only({ ...drawing, from: { type: "drawing", scene: "s2" } }),
    ).toEqual([gone]);
    expect(
      only({ ...frame, from: { type: "frame", scene: "s9", at: 0 } }),
    ).toEqual([gone]);
    expect(messages({ pictures: [] })).toEqual([
      "A full picture takes 1 pictures; there are 0",
    ]);
    expect(only(hills, { visuals: [page] })).toEqual([
      "a web page is not a picture for a thumbnail",
    ]);
    expect(only(frame, { visuals: [page] })).toHaveLength(1);
    expect(only(hills, { visuals: [{ ...page, kind: "logo" }] })).toEqual([
      "a logo is not a picture for a thumbnail",
    ]);
  });

  test("one enlarged until it blurs is refused", () => {
    expect(
      only({ ...hills, crop: { x: 0.5, y: 0.5, width: 0.1, height: 0.1 } }),
    ).toEqual([expect.stringContaining("blurred")]);
  });

  test("the credit a licence asks for is there, also for what a frame shows", () => {
    const { plan } = context;
    const credit = "Photo: A. Painter, CC BY 4.0";
    expect(thumbnailCredit([hills], plan, VISUALS)).toBe(credit);
    expect(thumbnailCredit([frame], plan, VISUALS)).toBe(credit);
    expect(thumbnailCredit([drawing], plan, VISUALS)).toBeNull();
    for (const licence of [
      "Public domain",
      "CC0",
      "NASA media, not copyrighted",
    ])
      expect(
        thumbnailCredit([hills], plan, [{ ...VISUALS[0]!, licence }]),
      ).toBeNull();
    expect(messages({ pictures: [hills] })).toEqual([
      "the credit a picture's licence asks for is missing",
    ]);
  });

  test("a crop fills its area, the picture covers the box, and tight shows nothing else", () => {
    const source = { width: 2000, height: 1000 };
    const crop = { x: 0.4, y: 0.4, width: 0.2, height: 0.2 };
    const box = { width: 1000, height: 1000 };
    const loose = placed(crop, source, box);
    expect(loose).toEqual({ scale: 2.5, left: -2000, top: -750 });
    const edge = placed({ ...crop, x: 0, y: 0 }, source, box);
    expect(Math.abs(edge.left) + Math.abs(edge.top)).toBe(0);
    const tight = placed(crop, source, box, undefined, true);
    expect(tight.scale).toBe(5);
    expect(tight.top).toBeCloseTo(-0.4 * 5000);
    expect(tight.left).toBeLessThanOrEqual(-0.4 * 10_000);
    expect(tight.left + 0.6 * 10_000).toBeGreaterThanOrEqual(1000);
  });
});

test("three options share no layout, no picture and no words", () => {
  const a = idea({ pictures: [hills], words: ["Gone."] });
  const b = idea({ layout: "banner", pictures: [frame], words: ["gone"] });
  const c = idea({ layout: "banner", pictures: [tiles], words: ["Full"] });
  // The frame shows the same photo.
  expect(thumbnailsAlike([a, b, c], context)).toEqual([
    "options 1 and 2 show the same picture",
    "options 1 and 2 have the same words",
    "options 2 and 3 have the same layout",
  ]);
});

test("settings: what a layout does not read, or cannot, is left out; a sober video has no alarm", () => {
  const drawn = (settings: ThumbnailIdea["settings"], sober = false) =>
    drawnThumbnail(
      idea({ layout: "pattern", pictures: [], settings }),
      thumbnailPlan("print", sober),
      DEFAULT_BRAND_KIT,
    );
  expect(
    drawn({ font: "serif", paint: "gold", signs: "01", side: "light" })
      .settings,
  ).toEqual({ signs: "01", side: "light" });
  expect(
    drawnThumbnail(
      idea({ settings: {} }),
      thumbnailPlan("print", true),
      DEFAULT_BRAND_KIT,
    ).blocks[0]!.face,
  ).toBe("serif");
});

test("every layout says in plain words what it takes", () => {
  expect(THUMBNAIL_LAYOUTS.length).toBeGreaterThanOrEqual(10);
  for (const { title, words, pictures } of THUMBNAIL_LAYOUTS) {
    expect(title).toMatch(/^[A-Z]/);
    expect(words.length).toBeGreaterThan(0);
    expect(pictures.max).toBeGreaterThanOrEqual(pictures.min);
  }
});
