import {
  cueWord,
  figuresIn,
  shownBy,
  spokenWords,
  type BrandKit,
  type ScriptOutput,
  type StoryboardPlan,
  type ThumbnailPicture,
  type Visual,
} from "@media/schema";
import { contrast } from "../colour.js";
import { sourceLine } from "../visuals.js";
import {
  drawnThumbnail,
  type ThumbnailBlock,
  type ThumbnailWish,
} from "./blocks.js";
import { thumbnailLayout, THUMBNAIL_SAFE } from "./layouts.js";
import { drawingOf, placed, sourceOf } from "./picture.js";

// What code can check of a thumbnail (V12-100), in the browser while the owner
// types and in the worker. Every message is in plain words, for the owner too.

/** 11 px high on a phone's grid, 120 px wide: smaller than this is not read. */
export const THUMBNAIL_MIN_PX = 100;
/** The second line may be a little smaller. */
export const THUMBNAIL_SMALL_PX = 72;
/** Big type on a flat colour. */
export const THUMBNAIL_CONTRAST = 3;
/** A photo enlarged more than this is visibly blurred. */
const MAX_BLOWN_UP = 3;

export interface ThumbnailIssue {
  /** What it is about, so that the page can say it beside the right field. */
  at: "layout" | "words" | "pictures";
  /** For `words`: which one, from 0. */
  line?: number;
  message: string;
}

export interface ThumbnailContext {
  plan: StoryboardPlan;
  visuals: readonly Visual[];
  brandKit: BrandKit;
  /** With them, a number in the words has to be a number of the video. */
  script?: ScriptOutput;
  facts?: readonly string[];
}

/** Licences that ask for no name. */
const FREE = /public domain|\bCC0\b|\bPDM?\b|not copyrighted/i;

const says = (text: string) => `“${text.replaceAll("\n", " ")}”`;

function wordIssues(
  design: ThumbnailWish,
  { plan, brandKit, script, facts = [] }: ThumbnailContext,
): ThumbnailIssue[] {
  const layout = thumbnailLayout(design.layout)!;
  const issues: ThumbnailIssue[] = [];
  const least = layout.words.filter((w) => !w.optional).length;
  if (design.words.length < least)
    issues.push({
      at: "words",
      line: design.words.length,
      message: `${layout.title} needs ${least} lines; ${design.words.length} is there`,
    });
  design.words.slice(layout.words.length).forEach((w, i) =>
    issues.push({
      at: "words",
      line: layout.words.length + i,
      message: `${layout.title} has no place for ${says(w)}`,
    }),
  );
  const known =
    script &&
    figuresIn([...script.sections.map((s) => s.text), ...facts].join("\n"));
  design.words.slice(0, layout.words.length).forEach((text, line) => {
    const { max } = layout.words[line]!;
    const length = text.replaceAll("\n", " ").length;
    if (length > max)
      issues.push({
        at: "words",
        line,
        message: `${says(text)} has ${length} characters; ${max} fit there`,
      });
    if (known)
      for (const n of figuresIn(text))
        if (!known.has(n))
          issues.push({
            at: "words",
            line,
            message: `${n} is a number the video does not say`,
          });
  });
  for (const b of drawnThumbnail(design, plan, brandKit).blocks)
    issues.push(...blockIssues(b, design.words));
  return issues;
}

function blockIssues(
  b: ThumbnailBlock,
  words: readonly string[],
): ThumbnailIssue[] {
  const at = {
    at: "words" as const,
    ...(b.line !== null && { line: b.line }),
  };
  const said = b.line === null ? b.lines.join(" ") : words[b.line];
  if (!said) return []; // its line is missing, which is said already
  const text = says(said);
  const issues: ThumbnailIssue[] = [];
  const least =
    b.line === 0 ? THUMBNAIL_MIN_PX : b.line === null ? 40 : THUMBNAIL_SMALL_PX;
  if (b.size < least)
    issues.push({
      ...at,
      message: `${text} is too long to be read at the size of a phone's grid: fewer or shorter words`,
    });
  const { top, bottom, left, right } = THUMBNAIL_SAFE;
  if (
    b.y < top ||
    b.y + b.height > bottom ||
    b.x < left ||
    b.x + b.width > right
  )
    issues.push({
      ...at,
      message: `${text} does not stay in the middle square, which every platform shows`,
    });
  if (b.on && contrast(b.colour, b.on) < THUMBNAIL_CONTRAST)
    issues.push({
      ...at,
      message: `${text} does not stand out from the colour under it`,
    });
  return issues;
}

/** Everything a picture shows from outside: itself, or what is in the scene. */
export function visualsIn(
  { from }: ThumbnailPicture,
  plan: StoryboardPlan,
  visuals: readonly Visual[],
): Visual[] {
  if (from.type === "drawing") return [];
  const ids =
    from.type === "visual"
      ? [from.visual]
      : shownBy(plan.scenes.find((s) => s.id === from.scene)?.props);
  return visuals.filter((v) => ids.includes(v.assetId));
}

function pictureIssues(
  design: ThumbnailWish,
  { plan, visuals }: ThumbnailContext,
): ThumbnailIssue[] {
  const layout = thumbnailLayout(design.layout)!;
  const { min, max } = layout.pictures;
  const issue = (message: string): ThumbnailIssue => ({
    at: "pictures",
    message,
  });
  const count = design.pictures.length;
  const issues =
    count < min || count > max
      ? [
          issue(
            `${layout.title} takes ${min === max ? min : `${min} to ${max}`} pictures; there ${count === 1 ? "is" : "are"} ${count}`,
          ),
        ]
      : [];
  for (const picture of design.pictures) {
    const { from, crop } = picture;
    const source = sourceOf(picture, plan, visuals);
    if (!source || (from.type === "drawing" && !drawingOf(plan, from.scene))) {
      issues.push(issue("a picture is not one of this video's"));
      continue;
    }
    const shown = visualsIn(picture, plan, visuals);
    if (shown.some((v) => v.kind === "page"))
      issues.push(issue("a web page is not a picture for a thumbnail"));
    if (from.type === "visual" && shown[0]?.kind === "logo")
      issues.push(issue("a logo is not a picture for a thumbnail"));
    if (
      source.photo &&
      placed(
        crop,
        source,
        { width: 1080, height: count > 1 ? 960 : 1200 },
        undefined,
        design.settings.tight === true,
      ).scale > MAX_BLOWN_UP
    )
      issues.push(
        issue("a picture is blurred so close up: show more of it, or another"),
      );
  }
  if (
    design.credit === null &&
    thumbnailCredit(design.pictures, plan, visuals) !== null
  )
    issues.push(issue("the credit a picture's licence asks for is missing"));
  return issues;
}

/**
 * What the credit says: who made the pictures from outside, with the licence.
 * Null when none of them asks for it.
 */
export function thumbnailCredit(
  pictures: readonly ThumbnailPicture[],
  plan: StoryboardPlan,
  visuals: readonly Visual[],
): string | null {
  const shown = pictures.flatMap((p) => visualsIn(p, plan, visuals));
  const asking = [...new Set(shown)].filter(
    (v) => v.kind !== "logo" && !FREE.test(v.licence),
  );
  return sourceLine(asking)?.slice(0, 200) ?? null;
}

/** What is wrong with a design; none: it can be drawn and read. */
export function thumbnailIssues(
  design: ThumbnailWish,
  context: ThumbnailContext,
): ThumbnailIssue[] {
  if (!thumbnailLayout(design.layout))
    return [
      { at: "layout", message: `there is no layout called ${design.layout}` },
    ];
  return [...wordIssues(design, context), ...pictureIssues(design, context)];
}

const plainWords = (words: readonly string[]) =>
  spokenWords(words.join(" ")).map(cueWord).join(" ");
/** What a picture is taken from, so that two crops of it count as one. */
const originsOf = (
  picture: ThumbnailPicture,
  { plan, visuals }: ThumbnailContext,
): string[] => {
  const { from } = picture;
  return from.type === "visual"
    ? [from.visual]
    : [from.scene, ...visualsIn(picture, plan, visuals).map((v) => v.assetId)];
};

/** Three options are three ideas: no layout, picture or words twice. */
export function thumbnailsAlike(
  designs: readonly ThumbnailWish[],
  context: ThumbnailContext,
): string[] {
  return designs.flatMap((a, i) =>
    designs.slice(i + 1).flatMap((b, k) => {
      const pair = `options ${i + 1} and ${i + k + 2}`;
      const taken = a.pictures.flatMap((p) => originsOf(p, context));
      return [
        ...(a.layout === b.layout ? [`${pair} have the same layout`] : []),
        ...(b.pictures.some((p) =>
          originsOf(p, context).some((o) => taken.includes(o)),
        )
          ? [`${pair} show the same picture`]
          : []),
        ...(plainWords(a.words) === plainWords(b.words)
          ? [`${pair} have the same words`]
          : []),
      ];
    }),
  );
}
