import type { ThumbnailIdea, ThumbnailOutput, WorkerInfo } from "@media/schema";

/** A worker that takes every job there is. */
export const NEW_WORKER: WorkerInfo = {
  runtime: "macos-gpu",
  makesThumbnails: true,
  takesCover: true,
  measures: true,
};

/** An idea that names nothing of its video, unless `over` does. */
export const thumbnailIdea = (
  over: Partial<ThumbnailIdea> = {},
): ThumbnailIdea => ({
  idea: "A wanted poster",
  why: "A bird as an outlaw is funny at once.",
  layout: "poster",
  settings: { tilt: 2, paper: "#e8dcc0" },
  pictures: [],
  words: ["Wanted", "by the\narmy"],
  credit: null,
  uses: { facts: [], lines: [], scenes: [] },
  ...over,
});

/** What the job of an agent answers: three options, and the second is its choice. */
export function thumbnailOutput(
  png: string | readonly string[],
  jpeg: string | readonly string[],
  over: readonly Partial<ThumbnailIdea>[] = [],
): Extract<ThumbnailOutput, { type: "options" }> {
  const of = (ids: string | readonly string[], i: number) =>
    typeof ids === "string" ? ids : ids[i]!;
  return {
    type: "options",
    options: ["poster", "big-number", "two-halves"].map((layout, i) => ({
      ...thumbnailIdea({ layout, words: [`Option ${i + 1}`], ...over[i] }),
      firstWords: null,
      pngAssetId: of(png, i),
      jpegAssetId: of(jpeg, i),
    })),
    tip: { option: 1, reason: "It reads at the smallest size." },
    choice: { option: 1, by: "agent" },
  };
}
