import { isDeepStrictEqual } from "node:util";
import {
  chosenThumbnail,
  isStepOn,
  thumbnailDesigns,
  ThumbnailInput,
  ThumbnailOutput,
  type ThumbnailAction,
  type ThumbnailTask,
} from "@media/schema";
import { and, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { asset, step } from "../db/schema.js";
import { ConflictError, RejectedError } from "../errors.js";
import type { StepRow, Tx } from "./steps.js";

// The thumbnail step's own rules (V12-99, ADR-M19): what a version holds, and
// what the owner's actions make of it. `PipelineService.thumbnail` saves it.

type Options = Extract<ThumbnailOutput, { type: "options" }>;

/** The three options of a version, or why there are none to act on. */
export function optionsOf(row: StepRow): Options {
  const output = ThumbnailOutput.safeParse(row.output).data;
  if (output?.type === "options") return output;
  throw new ConflictError(
    `version ${row.version} of the thumbnail step has no options`,
  );
}

/** What a version was asked to do; undefined when this Studio cannot read it. */
const taskOf = (row: Pick<StepRow, "input">): ThumbnailTask | undefined =>
  ThumbnailInput.shape.task.safeParse(
    (row.input as { task?: unknown } | null)?.task,
  ).data;

/** Whether the owner approved the version before its new words were drawn. */
export function approvedAhead(row: StepRow): boolean {
  if (row.kind !== "thumbnail") return false;
  const task = taskOf(row);
  return task?.type === "redraw" && task.approve;
}

/**
 * The input of a version that is tried again: it still does what the owner
 * asked for. Changed words are drawn with what their options were made from.
 */
export function sameTask(row: Pick<StepRow, "input">, fresh: unknown): unknown {
  const task = taskOf(row);
  if (!task || task.type === "ideas") return fresh;
  return task.type === "redraw"
    ? row.input
    : { ...(fresh as ThumbnailInput), task };
}

/** The same three options, with the owner's choice. */
export const chosenBy = (made: Options, option: number): Options => ({
  ...made,
  choice: { option, by: "owner" },
});

/** The job that draws other words, or undefined when they are the ones it has. */
export function redrawn(
  row: StepRow,
  { option, words, approve }: Extract<ThumbnailAction, { action: "words" }>,
): ThumbnailInput | undefined {
  const made = optionsOf(row);
  const design = made.options[option]!;
  if (isDeepStrictEqual(design.words, words)) {
    if (approve) return undefined;
    throw new RejectedError("the option already has these words");
  }
  const input = ThumbnailInput.safeParse(row.input).data;
  if (!input)
    throw new ConflictError(
      "this thumbnail is in the format of an older Studio: ask for others",
    );
  const first = design.firstWords ?? design.words;
  const options = thumbnailDesigns(made.options);
  options[option] = {
    ...options[option]!,
    words,
    firstWords: isDeepStrictEqual(first, words) ? null : first,
  };
  return {
    ...input,
    comment: null,
    task: {
      type: "redraw",
      options,
      tip: made.tip,
      choice: { option, by: "owner" },
      approve,
    },
  };
}

/** Whether both images of the chosen option are still stored. */
export async function imagesThere(tx: Tx, made: Options): Promise<boolean> {
  const { pngAssetId, jpegAssetId } = chosenThumbnail(made)!;
  const ids = [...new Set([pngAssetId, jpegAssetId])];
  return (await tx.$count(asset, inArray(asset.id, ids))) === ids.length;
}

/**
 * V12-102: the JPEG each of these videos is shown with: of the last version
 * that was approved, so a new one shows once it is. A video without the step,
 * with a title card, or whose files were deleted, is not in the answer.
 */
export async function chosenImages(
  db: Db | Tx,
  videoIds: readonly string[],
): Promise<Map<string, string>> {
  if (!isStepOn("thumbnail") || videoIds.length === 0) return new Map();
  const last = db
    .selectDistinctOn([step.videoId], {
      videoId: step.videoId,
      jpeg: sql<
        string | null
      >`${step.output} -> 'options' -> ((${step.output} -> 'choice' ->> 'option')::int) ->> 'jpegAssetId'`.as(
        "jpeg",
      ),
    })
    .from(step)
    .where(
      and(
        inArray(step.videoId, [...videoIds]),
        eq(step.kind, "thumbnail"),
        or(eq(step.status, "approved"), step.keepable),
        isNotNull(step.output),
      ),
    )
    .orderBy(step.videoId, desc(step.version))
    .as("last");
  const rows = await db
    .select({ videoId: last.videoId, id: asset.id })
    .from(last)
    .innerJoin(asset, eq(sql`${asset.id}::text`, last.jpeg));
  return new Map(rows.map((r) => [r.videoId, r.id]));
}
