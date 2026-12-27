import type { ThumbnailDesign } from "@media/schema";

// The one place that draws an option in the browser, while its words change.
// #360 gives `ThumbnailImage` and `thumbnailIssues` in @media/scenes: until
// then this lays the words over the stored picture. Only this file changes.

export interface Drawable {
  design: ThumbnailDesign;
  /** What the step was given: its plan, its pictures and the channel's look. */
  input: unknown;
}

/** A design with its words as they are now, before the worker drew them. */
export function LiveThumbnail({
  design,
  stored,
}: Drawable & {
  /** The picture as it was drawn last, when there is one. */
  stored: string | undefined;
}) {
  return (
    <span className="thumb-live">
      {stored && <img src={stored} alt="" />}
      <span>
        {design.words.map((words, i) => (
          <b key={i}>{words}</b>
        ))}
      </span>
    </span>
  );
}

const LONG_LINE = 13;
/** What is wrong with the words of a design, for the owner to read. */
export const useWordIssues = ({ design }: Drawable): string[] =>
  design.words.some((w) => w.split("\n").some((l) => l.length > LONG_LINE))
    ? ["Long lines get small. Break the line, or use fewer words."]
    : [];
