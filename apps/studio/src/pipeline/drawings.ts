import { isDeepStrictEqual } from "node:util";
import {
  commentLine,
  Drawing,
  drawnFrom,
  heardIn,
  isDrawing,
  spokenWords,
  StoryboardInput,
  StoryboardOutput,
  wordsDuring,
  type ClaimedJob,
  type CommentContext,
  type KeptDrawing,
  type LibraryItemInput,
  type PlannedScene,
  type StoryboardPlan,
  type WorkerInfo,
} from "@media/schema";
import { and, asc, eq, gt, isNotNull, isNull, lt, or } from "drizzle-orm";
import { recordEvent } from "../activity/events.js";
import { libraryItem, step, videoComment } from "../db/schema.js";
import type { InputContext } from "./inputs.js";
import type { StepRow, Tx } from "./steps.js";

/** The drawing a scene shows; undefined for any other scene. */
const drawingIn = (s: PlannedScene): Drawing | undefined =>
  isDrawing(s.scene)
    ? Drawing.safeParse((s.props as { drawing?: unknown } | null)?.drawing).data
    : undefined;

/** The owner's comments this version of the storyboard was asked to follow, or that came since. */
const openFor = (tx: Tx, row: StepRow) =>
  tx
    .select({
      atMs: videoComment.atMs,
      text: videoComment.text,
      context: videoComment.context,
      createdAt: videoComment.createdAt,
    })
    .from(videoComment)
    .where(
      and(
        eq(videoComment.videoId, row.videoId),
        or(
          isNull(videoComment.resolvedAt),
          gt(videoComment.resolvedAt, row.createdAt),
        ),
      ),
    )
    .orderBy(asc(videoComment.atMs));

/** The drawings (by scene) a comment was left on; all of them when it cannot be told which one. */
function leftOn(
  { scene, words }: CommentContext,
  plan: StoryboardPlan,
  script: StoryboardInput["script"],
): number[] {
  if (!scene || !isDrawing(scene)) return [];
  const drawings = plan.scenes.flatMap((s, i) =>
    isDrawing(s.scene) ? [i] : [],
  );
  const heard = spokenWords(words);
  const found = drawings.filter((i) =>
    heardIn(heard, wordsDuring(plan, script, i)),
  );
  return found.length > 0 ? found : drawings;
}

/**
 * V12-52: the drawings of the last version of this storyboard, each with what
 * it was made from. The worker keeps those the new plan asks for again, unless
 * the agent that plans finds that the owner's words concern them. One the owner
 * left a comment on since it was made is not sent, so it is drawn again. One
 * that failed is not there: its place went to another scene, which is planned
 * as any other.
 */
export async function drawnBefore(
  tx: Tx,
  row: StepRow,
): Promise<KeptDrawing[]> {
  const made = await tx
    .select({
      input: step.input,
      output: step.output,
      createdAt: step.createdAt,
    })
    .from(step)
    .where(
      and(
        eq(step.videoId, row.videoId),
        eq(step.kind, "storyboard"),
        lt(step.version, row.version),
        isNotNull(step.output),
      ),
    )
    .orderBy(asc(step.version));
  const versions = made.flatMap(({ output, ...rest }) => {
    const plan = StoryboardOutput.safeParse(output).data?.plan;
    return plan ? [{ ...rest, plan }] : [];
  });
  const last = versions.at(-1);
  const script = StoryboardInput.safeParse(last?.input).data?.script;
  if (!last || !script || !last.plan.scenes.some(drawingIn)) return [];
  const open = await openFor(tx, row);
  return last.plan.scenes.flatMap((s, i): KeptDrawing[] => {
    const drawing = drawingIn(s);
    if (!drawing) return [];
    // The version it was made in: the owner may have edited the scene around it since.
    const at = (plan: StoryboardPlan) =>
      plan.scenes.findIndex((x) => isDeepStrictEqual(drawingIn(x), drawing));
    const origin = versions.find((v) => at(v.plan) >= 0)!;
    const input = StoryboardInput.safeParse(origin.input).data;
    if (!input) return [];
    // A comment that is still open was answered when that version was asked for with it.
    const read = new Set(input.comment?.split("\n"));
    const isAnswered = (c: (typeof open)[number]) =>
      c.createdAt <= origin.createdAt && read.has(commentLine(c));
    if (
      open.some(
        (c) =>
          !isAnswered(c) && leftOn(c.context, last.plan, script).includes(i),
      )
    )
      return [];
    return [
      {
        drawing,
        madeFrom: drawnFrom(input, origin.plan, at(origin.plan)),
        answered: open.filter(isAnswered).map(commentLine),
      },
    ];
  });
}

/**
 * The job as this worker can take it: an older one refuses a storyboard with
 * earlier drawings (V12-52), a preview with earlier sounds (V12-55), a
 * final that says what to draw (V12-59), a research that weighs its sources, or a script whose numbers in letters count (V14-7). One that draws apart is told that
 * this Studio takes a plan before its drawings (V12-62).
 */
export function forWorker(
  job: ClaimedJob,
  worker: WorkerInfo | undefined,
): ClaimedJob {
  const input = job.input as object;
  if (job.kind === "storyboard")
    return {
      ...job,
      input: {
        ...input,
        ...(!worker?.keepsDrawings && { drawn: undefined }),
        ...(worker?.drawsApart && { drawsApart: true }),
      },
    };
  if (job.kind === "preview" && !worker?.keepsSounds)
    return { ...job, input: { ...input, before: undefined } };
  if (job.kind === "research" && !worker?.measures)
    return { ...job, input: { ...input, weighs: undefined } };
  if (job.kind === "script" && !worker?.measures)
    return { ...job, input: { ...input, letters: undefined } };
  if (job.kind === "final" && !worker?.takesRedraw)
    return { ...job, input: { ...input, redraw: undefined } };
  return job;
}

/** The drawings of a storyboard as items of the channel's library (FR-SB-6, FR-LIB-2). */
function drawingItems(
  video: { id: string; channelId: string; title: string },
  { version, output }: { version: number; output: unknown },
): LibraryItemInput[] {
  const plan = StoryboardOutput.safeParse(output).data?.plan;
  return (plan?.scenes ?? []).flatMap((s): LibraryItemInput[] => {
    const props = s.props as { brief?: string; drawing?: unknown };
    if (!isDrawing(s.scene) || !props.drawing) return [];
    return [
      {
        scope: "channel",
        channelId: video.channelId,
        kind: "drawing",
        key: `drawing-${video.id.slice(0, 8)}-${s.id}`,
        version,
        meta: {
          video: video.title,
          scene: s.scene,
          props: s.props,
          durationMs: s.durationMs,
          ...(plan!.look && { look: plan!.look, side: s.side }),
        },
        assetId: null,
        licence: "own",
        source: "agent",
      },
    ];
  });
}

/**
 * Once the owner approves the finished video, its drawings join the channel's
 * library. Those that are there already stay as they are.
 */
export async function keepDrawings(
  tx: Tx,
  video: { id: string; channelId: string; title: string },
  approved: InputContext["approved"],
): Promise<void> {
  if (!approved.storyboard) return;
  const items = drawingItems(video, approved.storyboard);
  if (items.length === 0) return;
  const added = await tx
    .insert(libraryItem)
    .values(items)
    .onConflictDoNothing()
    .returning({ key: libraryItem.key, version: libraryItem.version });
  for (const { key, version } of added)
    await recordEvent(tx, {
      type: "library_item_added",
      actor: "system",
      channelId: video.channelId,
      data: { name: `drawing ${key}@${version}` },
    });
}
