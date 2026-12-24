import {
  ScriptInput,
  ScriptOutput,
  VARIETY,
  type RecentScript,
} from "@media/schema";
import { and, desc, eq, isNotNull, ne } from "drizzle-orm";
import { step, video } from "../db/schema.js";
import type { StepRow, Tx } from "./steps.js";

/** What a script used, as the next ones must know it (FR-SC-4). */
function used(title: string, script: ScriptOutput): RecentScript {
  const { text, kind } = script.hooks[script.chosenHook]!;
  return {
    title,
    hook: text,
    ...(kind && { hookKind: kind }),
    ...(script.story && { shape: script.story.shape }),
    ...(script.ending && { ending: script.ending }),
  };
}

/** The latest script of each of the channel's other videos, newest video first (FR-SC-4). */
export async function recentScripts(
  tx: Tx,
  videoId: string,
): Promise<RecentScript[]> {
  const [own] = await tx
    .select({ channelId: video.channelId })
    .from(video)
    .where(eq(video.id, videoId));
  if (!own) return [];
  const rows = await tx
    .selectDistinctOn([video.createdAt, video.id], {
      title: video.title,
      output: step.output,
    })
    .from(step)
    .innerJoin(video, eq(video.id, step.videoId))
    .where(
      and(
        eq(video.channelId, own.channelId),
        ne(video.id, videoId),
        eq(step.kind, "script"),
        isNotNull(step.output),
      ),
    )
    .orderBy(desc(video.createdAt), desc(video.id), desc(step.version))
    .limit(VARIETY.memory);
  return rows.flatMap(({ title, output }) => {
    const script = ScriptOutput.safeParse(output);
    return script.success ? [used(title, script.data)] : [];
  });
}

/**
 * The input a job starts with. A script's memory is read now and not when
 * the job was queued: scripts queued together must differ as well.
 */
export async function inputAtStart(
  tx: Tx,
  row: Pick<StepRow, "kind" | "videoId" | "input">,
): Promise<unknown> {
  if (row.kind !== "script") return row.input;
  const input = ScriptInput.safeParse(row.input);
  if (!input.success) return row.input;
  return { ...input.data, recent: await recentScripts(tx, row.videoId) };
}
