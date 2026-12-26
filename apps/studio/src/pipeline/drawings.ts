import { isDeepStrictEqual } from "node:util";
import {
  Drawing,
  drawnFrom,
  heardIn,
  isDrawing,
  spokenWords,
  StoryboardInput,
  StoryboardOutput,
  wordsDuring,
  type ClaimedJob,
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

/** The owner speaks of a drawing, in English or in French. */
const ABOUT_A_DRAWING = /draw|illustrat|dessin/i;

/** The drawings (by scene) the owner's comments were left on, as this version of the storyboard was asked for. */
async function commentedOn(
  tx: Tx,
  row: StepRow,
  plan: StoryboardPlan,
  script: StoryboardInput["script"],
): Promise<(scene: number) => boolean> {
  if (row.comment && ABOUT_A_DRAWING.test(row.comment)) return () => true;
  const open = await tx
    .select({ context: videoComment.context })
    .from(videoComment)
    .where(
      and(
        eq(videoComment.videoId, row.videoId),
        or(
          isNull(videoComment.resolvedAt),
          gt(videoComment.resolvedAt, row.createdAt),
        ),
      ),
    );
  const concerned = new Set<number>();
  for (const { context } of open) {
    if (!context.scene || !isDrawing(context.scene)) continue;
    const heard = spokenWords(context.words);
    const found = plan.scenes.flatMap((s, i) =>
      isDrawing(s.scene) && heardIn(heard, wordsDuring(plan, script, i))
        ? [i]
        : [],
    );
    // It cannot be told which one: all of them.
    if (found.length === 0) return () => true;
    for (const i of found) concerned.add(i);
  }
  return (scene) => concerned.has(scene);
}

/**
 * V12-52: the drawings of the last version of this storyboard, each with what
 * it was made from. The worker keeps those the new plan asks for again. One
 * the owner commented on is left out, so it is drawn again. One that failed
 * is not there: its place went to another scene, which is planned as any other.
 */
export async function drawnBefore(
  tx: Tx,
  row: StepRow,
): Promise<KeptDrawing[]> {
  const made = await tx
    .select({ input: step.input, output: step.output })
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
  const versions = made.flatMap(({ input, output }) => {
    const plan = StoryboardOutput.safeParse(output).data?.plan;
    return plan ? [{ input, plan }] : [];
  });
  const last = versions.at(-1);
  const script = StoryboardInput.safeParse(last?.input).data?.script;
  if (!last || !script || !last.plan.scenes.some(drawingIn)) return [];
  const commented = await commentedOn(tx, row, last.plan, script);
  return last.plan.scenes.flatMap((s, i): KeptDrawing[] => {
    const drawing = drawingIn(s);
    if (!drawing || commented(i)) return [];
    // The version it was made in: the owner may have edited the scene around it since.
    const at = (plan: StoryboardPlan) =>
      plan.scenes.findIndex((x) => isDeepStrictEqual(drawingIn(x), drawing));
    const origin = versions.find((v) => at(v.plan) >= 0)!;
    const input = StoryboardInput.safeParse(origin.input).data;
    return input
      ? [{ drawing, madeFrom: drawnFrom(input, origin.plan, at(origin.plan)) }]
      : [];
  });
}

/** The job as this worker can take it: one from before V12-52 refuses a storyboard with earlier drawings. */
export function forWorker(
  job: ClaimedJob,
  worker: WorkerInfo | undefined,
): ClaimedJob {
  if (job.kind !== "storyboard" || worker?.keepsDrawings) return job;
  return {
    ...job,
    input: { ...(job.input as StoryboardInput), drawn: undefined },
  };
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
