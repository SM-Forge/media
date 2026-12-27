import {
  THUMBNAIL_PLAYER,
  ThumbnailImage,
  thumbnailIssues,
  type ThumbnailImageProps,
} from "@media/scenes";
import {
  ThumbnailInput,
  visualsShown,
  type ThumbnailDesign,
  type Visual,
} from "@media/schema";
import { Thumbnail } from "@remotion/player";
import { useMemo, type ReactNode } from "react";
import { useAssetUrls } from "./assets.js";

// Loaded only when words change, in its own chunk: Remotion and the scenes are
// the heaviest code of the Studio (see preview.tsx).

/** What a design is drawn from; undefined for an input of another release. */
const partsOf = (input: unknown) =>
  ThumbnailInput.pick({
    plan: true,
    visuals: true,
    brandKit: true,
    avatar: true,
    script: true,
    facts: true,
  })
    .strip()
    .safeParse(input).data;

/** The pictures from outside that this design shows, itself or in a scene. */
function shownBy(
  { pictures }: ThumbnailDesign,
  { plan, visuals }: NonNullable<ReturnType<typeof partsOf>>,
): Visual[] {
  const ids = pictures.flatMap(({ from }) =>
    from.type === "visual"
      ? [from.visual]
      : visualsShown(plan.scenes.filter((s) => s.id === from.scene)),
  );
  return visuals.filter((v) => ids.includes(v.assetId));
}

export function DrawnThumbnail({
  design,
  input,
  meanwhile,
}: {
  design: ThumbnailDesign;
  input: unknown;
  /** Until its pictures can load, or when it cannot be drawn here. */
  meanwhile: ReactNode;
}) {
  const parts = useMemo(() => partsOf(input), [input]);
  const shown = useMemo(
    () => (parts ? shownBy(design, parts) : []),
    [design, parts],
  );
  const urls = useAssetUrls(shown.map((v) => v.assetId));
  const props = useMemo<ThumbnailImageProps | undefined>(
    () =>
      parts &&
      urls.data && {
        design,
        plan: parts.plan,
        script: parts.script,
        brandKit: parts.brandKit,
        avatar: parts.avatar,
        visuals: shown.map((v) => ({ ...v, url: urls.data![v.assetId]! })),
      },
    [design, parts, shown, urls.data],
  );
  if (!props) return meanwhile;
  return (
    <Thumbnail
      {...THUMBNAIL_PLAYER}
      component={ThumbnailImage}
      inputProps={props}
      style={{ width: "100%", height: "100%" }}
      errorFallback={() => meanwhile}
    />
  );
}

/** What is wrong with its words, as the worker will check them. */
export function wordIssues(design: ThumbnailDesign, input: unknown): string[] {
  const parts = partsOf(input);
  if (!parts) return [];
  return thumbnailIssues(design, parts)
    .filter((issue) => issue.at === "words")
    .map(({ message }) => `${message[0]!.toUpperCase()}${message.slice(1)}.`);
}
