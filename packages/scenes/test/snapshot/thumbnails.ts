import type { StoryboardPlan, ThumbnailPicture } from "@media/schema";
import {
  DEFAULT_BRAND_KIT,
  EXAMPLE_DRAWING,
  THUMBNAIL_LAYOUTS,
  type SceneVisual,
  type ThumbnailImageProps,
  type ThumbnailLayoutName,
} from "../../src/index.js";

// V12-100: each layout with words as short and as long as it takes, and the
// ways it can be drawn that differ most. The pictures are drawn here.

const svg = (width: number, height: number, inner: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${inner}</svg>`)}`;

const HILLS = svg(
  1600,
  1200,
  `<rect width="1600" height="1200" fill="#9cc4d8"/><circle cx="1180" cy="300" r="120" fill="#fff3c9"/><path d="M0 760 420 360 760 700 1080 420 1600 820V1200H0z" fill="#53707c"/><path d="M0 940 500 760 1000 930 1600 800V1200H0z" fill="#2f4a3f"/><g fill="#f0e6d2"><rect x="700" y="700" width="200" height="180"/><path d="M670 700 800 590 930 700z"/></g>`,
);
const TILES = svg(
  1200,
  1200,
  Array.from(
    { length: 64 },
    (_, i) =>
      `<rect x="${(i % 8) * 150}" y="${Math.floor(i / 8) * 150}" width="140" height="140" rx="30" fill="${["#c2452d", "#e79a3c", "#f2d28b", "#7a2a1e"][(i * 7 + Math.floor(i / 8)) % 4]}"/>`,
  ).join(""),
);

const visual = (
  assetId: string,
  url: string,
  width: number,
  height: number,
): SceneVisual => ({
  kind: "image",
  assetId,
  shows: "a picture drawn for this test",
  source: "https://example.org/picture",
  licence: "CC BY 4.0",
  credit: "A. Painter",
  width,
  height,
  url,
});
export const HILLS_ID = "6f1c1b7e-0000-4000-8000-0000000000d1";
export const TILES_ID = "6f1c1b7e-0000-4000-8000-0000000000d2";
export const VISUALS: SceneVisual[] = [
  visual(HILLS_ID, HILLS, 1600, 1200),
  visual(TILES_ID, TILES, 1200, 1200),
];

export const thumbnailPlan = (
  look: NonNullable<StoryboardPlan["look"]>,
  sober = false,
): StoryboardPlan => ({
  schemaVersion: 1,
  channelId: "6f1c1b7e-0000-4000-8000-0000000000c1",
  language: "en",
  captions: { style: "pop" },
  look,
  ...(sober && { sober }),
  scenes: [
    {
      id: "s1",
      scene: "drawing@1",
      section: 0,
      durationMs: 6000,
      side: "dark",
      props: {
        brief: "A lighthouse finds a small boat.",
        instead: null,
        drawing: EXAMPLE_DRAWING,
      },
    },
    {
      id: "s2",
      scene: "photo@2",
      section: 0,
      durationMs: 4000,
      side: "light",
      props: {
        visual: HILLS_ID,
        cutout: false,
        focus: null,
        title: null,
        label: null,
        stamp: null,
      },
    },
  ],
});

const whole = { x: 0, y: 0, width: 1, height: 1 };
export const hills: ThumbnailPicture = {
  from: { type: "visual", visual: HILLS_ID },
  crop: { x: 0.35, y: 0.4, width: 0.3, height: 0.4 },
};
export const tiles: ThumbnailPicture = {
  from: { type: "visual", visual: TILES_ID },
  crop: whole,
};
export const drawing: ThumbnailPicture = {
  from: { type: "drawing", scene: "s1" },
  crop: { x: 0.1, y: 0.3, width: 0.8, height: 0.4 },
};
export const frame: ThumbnailPicture = {
  from: { type: "frame", scene: "s2", at: 0.5 },
  crop: { x: 0, y: 0.2, width: 1, height: 0.5 },
};

type Look = NonNullable<StoryboardPlan["look"]>;
interface Case {
  look: Look;
  pictures?: ThumbnailPicture[];
  short: string[];
  long: string[];
  settings?: Record<string, string | number | boolean>;
}
/** As long as each line may be, in real words. */
const CASES: Record<ThumbnailLayoutName, Case> = {
  "full-picture": {
    look: "night",
    pictures: [hills],
    short: ["Gone."],
    long: ["Nobody lives there anymore", "Except one stubborn man"],
  },
  "two-halves": {
    look: "print",
    pictures: [hills, tiles],
    short: ["July", "May"],
    long: ["Twelve small villages", "One enormous mistake"],
  },
  "big-number": {
    look: "bold",
    short: ["7", "keys"],
    long: ["1,250,000", "coins that nobody ever wanted back"],
    settings: { paint: "accent" },
  },
  poster: {
    look: "print",
    pictures: [hills],
    short: ["Lost"],
    long: ["Extraordinary!", "for sale, by its builder"],
  },
  message: {
    look: "night",
    pictures: [hills],
    short: ["Hi?"],
    long: ["Is anybody still there?", "The answer took eleven years"],
  },
  shape: {
    look: "paper",
    pictures: [tiles],
    short: ["Full."],
    long: ["Everything they ever collected", "in one very small house"],
    settings: { glyph: "house", side: "light" },
  },
  pattern: {
    look: "night",
    short: ["Again"],
    long: ["The same mistake each time", "for five whole months"],
    settings: { signs: "0110 1001" },
  },
  "close-up": {
    look: "paper",
    pictures: [drawing],
    short: ["Here"],
    long: ["Unbelievably small", "and it moves the ship"],
  },
  "film-frame": {
    look: "print",
    pictures: [frame],
    short: ["Dawn."],
    long: ["Then the whole valley went silent", "November 1940, before seven"],
  },
  banner: {
    look: "bold",
    pictures: [tiles],
    short: ["No!"],
    long: ["Not again, ever!"],
  },
  quote: {
    look: "night",
    pictures: [hills],
    short: ["Never.", "The mayor"],
    long: [
      "I have never seen a hill move so fast before",
      "A farmer from next door",
    ],
  },
  "plain-card": {
    look: "bold",
    short: ["Why?"],
    long: [
      "You have been holding it wrong all along",
      "since the very first day",
    ],
  },
};

/** What a layout can also be: without its picture, on the other side, sober. */
const OTHERS: Record<
  string,
  Omit<Case, "short" | "long"> & {
    layout: string;
    words: string[];
    sober?: true;
  }
> = {
  "full-picture-top": {
    layout: "full-picture",
    look: "paper",
    pictures: [drawing],
    words: ["Too late.", "Or was it?"],
    settings: { place: "top", side: "light" },
  },
  "full-picture-sober": {
    layout: "full-picture",
    look: "print",
    sober: true,
    pictures: [hills],
    words: ["It began here."],
  },
  "two-halves-plain": {
    layout: "two-halves",
    look: "night",
    words: ["31 keys", "or 6?"],
    settings: { note: "git log --oneline --graph" },
  },
  "two-halves-one": {
    layout: "two-halves",
    look: "paper",
    pictures: [tiles],
    words: ["All this", "in a pocket"],
  },
  "big-number-picture": {
    layout: "big-number",
    look: "night",
    pictures: [drawing],
    words: ["42 mph", "a strong breeze"],
  },
  "message-plain": {
    layout: "message",
    look: "paper",
    words: ["Moving out?", "Not yet.", "Now!"],
  },
  "pattern-shape": {
    layout: "pattern",
    look: "print",
    words: ["1,000 of them"],
    settings: { glyph: "paw", paint: "alert" },
  },
  "banner-sober": {
    layout: "banner",
    look: "print",
    sober: true,
    pictures: [hills],
    words: ["Closed"],
    settings: { place: "top" },
  },
  "plain-card-keys": {
    layout: "plain-card",
    look: "night",
    words: ["Deux lettres suffisent.", "déjà"],
    settings: { keys: "l g" },
  },
  "plain-card-shape": {
    layout: "plain-card",
    look: "bold",
    words: ["Who has it?"],
    settings: { glyph: "key", paint: "accent", side: "dark" },
  },
  "unknown-layout": {
    layout: "of-a-later-version",
    look: "paper",
    words: ["Still drawn"],
  },
};

const propsOf = (
  layout: string,
  { look, pictures = [], settings = {} }: Omit<Case, "short" | "long">,
  words: string[],
  sober?: boolean,
): ThumbnailImageProps => ({
  design: {
    idea: "A test",
    why: "A test",
    layout,
    settings,
    pictures,
    words,
    credit: pictures.length > 0 ? "Photo: A. Painter, CC BY 4.0" : null,
    uses: { facts: [], lines: [], scenes: [] },
  },
  plan: thumbnailPlan(look, sober),
  visuals: VISUALS,
  brandKit: DEFAULT_BRAND_KIT,
});

/** Every thumbnail that has a snapshot, by its name. */
export const THUMBNAILS: Record<string, ThumbnailImageProps> =
  Object.fromEntries([
    ...THUMBNAIL_LAYOUTS.flatMap(({ name }) =>
      (["short", "long"] as const).map((k) => [
        `thumbnail-${name}-${k}`,
        propsOf(name, CASES[name], CASES[name][k]),
      ]),
    ),
    ...Object.entries(OTHERS).map(([name, o]) => [
      `thumbnail-${name}`,
      propsOf(o.layout, o, o.words, o.sober),
    ]),
  ]);
export const THUMBNAIL_IDS = Object.keys(THUMBNAILS);
