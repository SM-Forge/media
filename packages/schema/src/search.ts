import { z } from "zod";
import { Id, VideoStatus } from "./common.js";
import { SECTION_KINDS } from "./stories.js";
import { TopicStatus } from "./trends.js";

// Search in the content (PRD FR-UI-6): titles, topics and script lines.

export const SEARCH_MIN_CHARS = 2;
/** The most hits of one kind. */
export const SEARCH_LIMIT = 100;

/** `GET /api/search`: every word must be in the same title, topic or line. */
export const SearchQuery = z.strictObject({
  q: z.string().trim().min(SEARCH_MIN_CHARS).max(100),
});
export type SearchQuery = z.infer<typeof SearchQuery>;

export const SearchResults = z.strictObject({
  /** Videos whose title or topic matches, newest first. */
  videos: z.array(
    z.strictObject({
      videoId: Id,
      channelId: Id,
      title: z.string(),
      status: VideoStatus,
    }),
  ),
  /** Lines of the latest version of a script. */
  lines: z.array(
    z.strictObject({
      videoId: Id,
      channelId: Id,
      videoTitle: z.string(),
      /** Its place in the script, from 0. */
      index: z.number().int().min(0),
      kind: z.enum(SECTION_KINDS),
      text: z.string(),
    }),
  ),
  /** Topics the Topics page lists, best score first. */
  topics: z.array(
    z.strictObject({
      topicId: Id,
      channelId: Id,
      channelName: z.string(),
      title: z.string(),
      score: z.number(),
      status: TopicStatus,
    }),
  ),
});
export type SearchResults = z.infer<typeof SearchResults>;

const FOLDS: Record<string, string> = {
  a: "àáâãäåÀÁÂÃÄÅ",
  c: "çÇ",
  e: "èéêëÈÉÊË",
  i: "ìíîïÌÍÎÏ",
  n: "ñÑ",
  o: "òóôõöÒÓÔÕÖ",
  u: "ùúûüÙÚÛÜ",
  y: "ýÿÝŸ",
  "'": "’‘",
};
/** The same letter with and without its accent, for the database's `translate`. */
export const FOLD_FROM = Object.values(FOLDS).join("");
export const FOLD_TO = Object.entries(FOLDS)
  .map(([to, from]) => to.repeat(from.length))
  .join("");

/** Text as the search compares it: lower case, without accents. */
export function fold(text: string): string {
  return [...text.normalize("NFC")]
    .map((c) => {
      const at = FOLD_FROM.indexOf(c);
      return at < 0 ? c : FOLD_TO[at];
    })
    .join("")
    .toLowerCase();
}

export const searchWords = (query: string): string[] =>
  fold(query).split(/\s+/).filter(Boolean);
