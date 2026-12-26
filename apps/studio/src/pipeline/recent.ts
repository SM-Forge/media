import {
  PreviewInput,
  sceneKey,
  ScriptInput,
  ScriptOutput,
  StoryboardInput,
  StoryboardOutput,
  VARIETY,
  type RecentScript,
  type RecentStoryboard,
} from "@media/schema";
import { and, desc, eq, isNotNull, ne } from "drizzle-orm";
import { step, video } from "../db/schema.js";
import { drawnBefore } from "./drawings.js";
import { soundMemory, soundsBefore } from "./sounds.js";
import type { StepRow, Tx } from "./steps.js";

/** What a script used, as the next ones must know it (FR-SC-4). */
function used(title: string, script: ScriptOutput): RecentScript {
  const { text, kind } = script.hooks[script.chosenHook]!;
  const cta = script.sections.at(-1);
  return {
    title,
    hook: text,
    ...(kind && { hookKind: kind }),
    ...(script.story && { shape: script.story.shape }),
    ...(script.ending && { ending: script.ending }),
    ...(cta?.kind === "cta" && { closing: cta.text }),
  };
}

/** How a video looked, as the next ones must know it (FR-SB-7). */
const looked = (
  title: string,
  { plan }: StoryboardOutput,
): RecentStoryboard => ({
  title,
  ...(plan.look && { look: plan.look }),
  scenes: plan.scenes.map((s) => sceneKey(s.scene)),
});

/** The latest output of a step in each of the channel's other videos, newest video first. */
async function lastOutputs(
  tx: Tx,
  videoId: string,
  kind: "script" | "storyboard" | "preview",
): Promise<{ title: string; output: unknown }[]> {
  const [own] = await tx
    .select({ channelId: video.channelId })
    .from(video)
    .where(eq(video.id, videoId));
  if (!own) return [];
  return tx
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
        eq(step.kind, kind),
        isNotNull(step.output),
      ),
    )
    .orderBy(desc(video.createdAt), desc(video.id), desc(step.version))
    .limit(VARIETY.memory);
}

/**
 * The input a job starts with. The memory of a script, a storyboard or a preview is read
 * now and not when the job was queued: those queued together must differ as well.
 * So are the drawings a storyboard may keep, whichever way its new version was asked for.
 */
export async function inputAtStart(tx: Tx, row: StepRow): Promise<unknown> {
  if (row.kind === "script") {
    const input = ScriptInput.safeParse(row.input).data;
    if (!input) return row.input;
    const last = await lastOutputs(tx, row.videoId, "script");
    const recent = last.flatMap(({ title, output }) => {
      const script = ScriptOutput.safeParse(output).data;
      return script ? [used(title, script)] : [];
    });
    return { ...input, recent };
  }
  if (row.kind === "storyboard") {
    const input = StoryboardInput.safeParse(row.input).data;
    if (!input) return row.input;
    const last = await lastOutputs(tx, row.videoId, "storyboard");
    const recent = last.flatMap(({ title, output }) => {
      const board = StoryboardOutput.safeParse(output).data;
      return board ? [looked(title, board)] : [];
    });
    const drawn = await drawnBefore(tx, row);
    // What an earlier attempt was given does not count.
    return {
      ...input,
      recent,
      drawn: drawn.length > 0 ? drawn : undefined,
    };
  }
  if (row.kind === "preview") {
    const input = PreviewInput.safeParse(row.input).data;
    if (!input) return row.input;
    const last = await lastOutputs(tx, row.videoId, "preview");
    return {
      ...input,
      ...(await soundMemory(
        tx,
        last.map((l) => l.output),
      )),
      // What an earlier attempt was given does not count.
      before: await soundsBefore(tx, row),
    };
  }
  return row.input;
}
