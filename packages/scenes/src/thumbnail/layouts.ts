import { z } from "zod";
import { Side } from "@media/schema";
import { GLYPH_NAMES } from "../glyphs.js";

// V12-100: the layouts of a thumbnail, as data: what the agent chooses from,
// what the page says about them, and what `thumbnailIssues` holds them to.

/** Where the words stay: every cut we know of keeps the middle square. */
export const THUMBNAIL_SAFE = {
  top: 420,
  bottom: 1500,
  left: 60,
  right: 1020,
} as const;

/** What a layout may read from an idea's `settings`; anything else is ignored. */
export const ThumbnailSettings = z.object({
  /** The side of the video's look; without it, the one the video opens on. */
  side: Side.optional().catch(undefined),
  /** What a flat ground is painted with. */
  paint: z.enum(["ground", "accent", "alert"]).optional().catch(undefined),
  /** Where the words stand on a picture. */
  place: z.enum(["top", "bottom"]).optional().catch(undefined),
  font: z.enum(["sans", "serif"]).optional().catch(undefined),
  /** False: no shade behind the words, where the picture is calm already. */
  shade: z.boolean().optional().catch(undefined),
  /** The picture in black and white. */
  grey: z.boolean().optional().catch(undefined),
  /** Nothing outside a crop is shown: the crop is cut instead. For a scan with a border or a caption. */
  tight: z.boolean().optional().catch(undefined),
  /** One of the library's shapes. */
  glyph: z.enum(GLYPH_NAMES).optional().catch(undefined),
  /** What a pattern repeats. */
  signs: z.string().trim().min(1).max(24).optional().catch(undefined),
  /** Up to four keys of a keyboard, with spaces between them. */
  keys: z
    .string()
    .trim()
    .regex(/^\S{1,5}( \S{1,5}){0,3}$/)
    .optional()
    .catch(undefined),
  /** A small line of code or a name above the words. */
  note: z.string().trim().min(1).max(40).optional().catch(undefined),
  /** The moment of a drawing or a clip that is shown, as a part of its length. */
  moment: z.number().min(0).max(1).optional().catch(undefined),
});
export type ThumbnailSettings = z.infer<typeof ThumbnailSettings>;
export type ThumbnailSetting = keyof ThumbnailSettings;

export interface ThumbnailLine {
  /** What the line is for, for the page's field. */
  title: string;
  /** Characters it holds at most, without its line breaks. */
  max: number;
  optional?: true;
}

export interface ThumbnailLayoutInfo {
  name: string;
  /** What the owner calls it. */
  title: string;
  /** For the agent: what it looks like, and when it is right. */
  about: string;
  words: readonly ThumbnailLine[];
  pictures: { min: number; max: number };
  settings: readonly ThumbnailSetting[];
}

const TONE = ["side"] as const;
const PICTURE = ["side", "grey", "tight", "moment"] as const;

export const THUMBNAIL_LAYOUTS = [
  {
    name: "full-picture",
    title: "A full picture",
    about:
      "One strong picture fills the frame, with one or two short lines over its foot or its top. For a picture that already makes one stop.",
    words: [
      { title: "The big line", max: 26 },
      { title: "The line under it", max: 24, optional: true },
    ],
    pictures: { min: 1, max: 1 },
    settings: [...PICTURE, "place", "font", "shade"],
  },
  {
    name: "two-halves",
    title: "Two halves",
    about:
      "Two things against each other, one above and one below, each with its line: before and after, two sides, two suspects. With two pictures; or with none, for two figures on two grounds.",
    words: [
      { title: "On the upper half", max: 22 },
      { title: "On the lower half", max: 22 },
    ],
    pictures: { min: 0, max: 2 },
    settings: [...PICTURE, "font", "note"],
  },
  {
    name: "big-number",
    title: "A big number",
    about:
      "One figure as large as the frame allows, and what it counts under it. On flat colour, or over a dark, calm picture. Only for a figure that surprises by itself.",
    words: [
      { title: "The number", max: 9 },
      { title: "What it counts", max: 34 },
    ],
    pictures: { min: 0, max: 1 },
    settings: [...PICTURE, "paint"],
  },
  {
    name: "poster",
    title: "A poster",
    about:
      "A printed notice: a frame, one heavy word in capitals, a picture, a line under it. Wanted, missing, for sale, closed: the subject treated as something it is not, or as an old announcement.",
    words: [
      { title: "The heading", max: 14 },
      { title: "The line under the picture", max: 24, optional: true },
    ],
    pictures: { min: 1, max: 1 },
    settings: [...PICTURE],
  },
  {
    name: "message",
    title: "A message",
    about:
      "Speech bubbles, as on a phone: what someone or something says, and the answer. With a picture below, the second line stands free over it; with none, up to three bubbles.",
    words: [
      { title: "The message", max: 24 },
      { title: "The answer", max: 30, optional: true },
      { title: "One more message", max: 24, optional: true },
    ],
    pictures: { min: 0, max: 1 },
    settings: [...PICTURE],
  },
  {
    name: "shape",
    title: "A shape filled with a picture",
    about:
      "A simple shape cut out of a picture, on a plain ground: a house made of bees, a drop of a crowd. For a picture that is a texture or a mass, and a shape that says what the video is about.",
    words: [
      { title: "The big line", max: 30 },
      { title: "The line under it", max: 26, optional: true },
    ],
    pictures: { min: 1, max: 1 },
    settings: [...PICTURE, "paint", "glyph", "font"],
  },
  {
    name: "pattern",
    title: "A pattern",
    about:
      "The same few signs or the same shape, over and over, and a band with the words across it. For too much of something: a code, a crowd, coins, copies.",
    words: [
      { title: "The big line", max: 26 },
      { title: "The line under it", max: 26, optional: true },
    ],
    pictures: { min: 0, max: 0 },
    settings: [...TONE, "paint", "signs", "glyph"],
  },
  {
    name: "close-up",
    title: "A close-up with labels",
    about:
      "Very close to one part of a drawing or a photo, with the words on labels in full colour. For the oddest detail; the labels name what one sees.",
    words: [
      { title: "The first label", max: 18 },
      { title: "The second label", max: 22, optional: true },
    ],
    pictures: { min: 1, max: 1 },
    settings: [...PICTURE, "place"],
  },
  {
    name: "film-frame",
    title: "A frame of a film",
    about:
      "A wide picture between two dark bands, as in a cinema, with quiet words in a serif under it. For real footage, a historic photo, a serious subject.",
    words: [
      { title: "The line under the frame", max: 34 },
      { title: "A small line after it", max: 34, optional: true },
    ],
    pictures: { min: 1, max: 1 },
    settings: [...PICTURE],
  },
  {
    name: "banner",
    title: "A band across the picture",
    about:
      "A close, full picture with one word on a slanted band across it. For a feeling everyone knows: again, stop, sold.",
    words: [{ title: "The word on the band", max: 16 }],
    pictures: { min: 1, max: 1 },
    settings: [...PICTURE, "paint", "place"],
  },
  {
    name: "quote",
    title: "Someone's words",
    about:
      "A picture above, and real words from the research or the script in large quotation marks under it, with who said them. Only words that were really said.",
    words: [
      { title: "The words that were said", max: 44 },
      { title: "Who said them", max: 24, optional: true },
    ],
    pictures: { min: 1, max: 1 },
    settings: [...PICTURE],
  },
  {
    name: "plain-card",
    title: "A plain card",
    about:
      "No picture: the words as large as they can be, on the video's own ground or in full colour, with one large shape or real keys above them if that says something. For a sentence that stops one by itself.",
    words: [
      { title: "The big line", max: 40 },
      { title: "The line under it", max: 30, optional: true },
    ],
    pictures: { min: 0, max: 0 },
    settings: [...TONE, "paint", "font", "glyph", "keys", "note"],
  },
] as const satisfies readonly ThumbnailLayoutInfo[];

export type ThumbnailLayoutName = (typeof THUMBNAIL_LAYOUTS)[number]["name"];

/** The layout of a stored option; undefined for one this version cannot draw. */
export const thumbnailLayout = (
  name: string,
): (ThumbnailLayoutInfo & { name: ThumbnailLayoutName }) | undefined =>
  THUMBNAIL_LAYOUTS.find((l) => l.name === name);
