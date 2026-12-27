import type { ThumbnailDesign } from "@media/schema";
import { useQuery } from "@tanstack/react-query";
import { Suspense } from "react";
import { lazyPart } from "./update.js";

// Draws an option in the browser while its words change, as the worker will
// (V12-100): thumbnail-draw.tsx, which loads when it is first needed.

const load = () => import("./thumbnail-draw.js");
const Drawn = lazyPart(() => load().then((m) => m.DrawnThumbnail));

export interface Drawable {
  design: ThumbnailDesign;
  /** What the step was given: its plan, its pictures and the channel's look. */
  input: unknown;
}

/** A design with its words as they are now, before the worker drew them. */
export function LiveThumbnail({
  design,
  input,
  stored,
}: Drawable & {
  /** The picture as it was drawn last, when there is one. */
  stored: string | undefined;
}) {
  // The words over the last picture, until the design itself can be drawn.
  const meanwhile = (
    <span className="thumb-live">
      {stored && <img src={stored} alt="" />}
      <span>
        {design.words.map((words, i) => (
          <b key={i}>{words}</b>
        ))}
      </span>
    </span>
  );
  return (
    <Suspense fallback={meanwhile}>
      <Drawn design={design} input={input} meanwhile={meanwhile} />
    </Suspense>
  );
}

/** What is wrong with the words of a design, for the owner to read. */
export function useWordIssues(
  { design, input }: Drawable,
  changed: boolean,
): string[] {
  const draw = useQuery({
    queryKey: ["thumbnail-draw"],
    queryFn: async () => ({ issues: (await load()).wordIssues }),
    enabled: changed,
    staleTime: Infinity,
  });
  return changed ? (draw.data?.issues(design, input) ?? []) : [];
}
