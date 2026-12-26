import { z } from "zod";
import { Id } from "./common.js";

// Real things a video can show (PRD FR-RS-2, V12-22): the research names
// them, the worker fetches them and reads their licence at the source.

export const VISUAL_KINDS = ["page", "image", "video", "logo"] as const;
export const VisualKind = z.enum(VISUAL_KINDS);
export type VisualKind = z.infer<typeof VisualKind>;

/**
 * What the research agent suggests. Loose on purpose: a bad idea is left out
 * when it is fetched, and never fails the brief.
 */
export const VisualIdea = z.strictObject({
  kind: VisualKind,
  /** What it shows; a logo: the exact name of the brand or project. */
  shows: z.string(),
  /** The page that shows it, or that describes the file; none for a logo. */
  url: z.string().nullable(),
  /** A page: the exact words to point at. */
  quote: z.string().nullable(),
});
export type VisualIdea = z.infer<typeof VisualIdea>;

/** A part of a picture, from 0 to 1 of its width and height. */
export const PictureBox = z.strictObject({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1),
});
export type PictureBox = z.infer<typeof PictureBox>;

const WebPage = z.url({ protocol: /^https$/ });

/** A file the video may show, and why it may (FR-RS-2, FR-LIB-3). */
export const Visual = z.strictObject({
  kind: VisualKind,
  assetId: Id,
  shows: z.string().min(1).max(300),
  /** The page it comes from. */
  source: WebPage,
  /** As the source states it, for example `CC BY 4.0`; a page: a short view, as proof. */
  licence: z.string().min(1).max(120),
  licenceUrl: WebPage.optional(),
  /** Who to name; null when the source names nobody. */
  credit: z.string().min(1).max(200).nullable(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** A video only. */
  durationMs: z.number().int().positive().optional(),
  /** A page: the words to point at, and where they stand on the picture, line by line. */
  quote: z.string().min(1).max(300).optional(),
  highlights: z.array(PictureBox).max(12).optional(),
});
export type Visual = z.infer<typeof Visual>;

/** An idea the worker could not use, and why, in plain words. */
export const VisualLeftOut = z.strictObject({
  kind: VisualKind,
  shows: z.string().min(1).max(300),
  why: z.string().min(1).max(200),
});
export type VisualLeftOut = z.infer<typeof VisualLeftOut>;

export const VISUAL_LIMITS = {
  /** Ideas looked at in one brief. */
  ideas: 22,
  pages: 5,
  videos: 3,
} as const;

/** Below this many pixels on its shorter side, a picture is blurred across the frame. */
export const SHARP_SIDE = 600;
/** V12-36: a photo that is sharp only as a small part of the frame, in a card. */
export const isSmallPicture = ({
  kind,
  width,
  height,
}: Pick<Visual, "kind" | "width" | "height">): boolean =>
  kind === "image" && Math.min(width, height) < SHARP_SIDE;
